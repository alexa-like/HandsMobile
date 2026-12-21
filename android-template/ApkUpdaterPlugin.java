package ai.handsmb;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdaterPlugin extends Plugin {
    private static final long MIN_VALID_APK_BYTES = 100 * 1024L;
    private static final int MAX_REDIRECTS = 10;

    private final ExecutorService executor = Executors.newSingleThreadExecutor(runnable -> {
        Thread t = new Thread(runnable, "handsmobile-apk-updater");
        t.setDaemon(true);
        return t;
    });

    private final AtomicBoolean downloadRunning = new AtomicBoolean(false);
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);

    private volatile File lastVerifiedApkFile = null;
    private volatile String pendingUrl = "";
    private volatile String pendingFileName = "HandsMobile-update.apk";
    private volatile long pendingExpectedSize = 0L;

    @PluginMethod
    public void getAppVersion(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageInfo info = getInstalledPackageInfo(ctx);
            JSObject ret = new JSObject();
            ret.put("version", info.versionName != null ? info.versionName : "1.0.0");
            ret.put("build", getVersionCodeCompat(info));
            ret.put("packageId", ctx.getPackageName());
            ret.put("signingSha256", extractSigningSha256(info));
            ret.put("canInstallPackages", canInstallPackagesCompat(ctx));
            ret.put("hasReadyInstaller", lastVerifiedApkFile != null && lastVerifiedApkFile.isFile());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not read installed app version.", e);
        }
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String url = call.getString("url", "");
        String rawName = call.getString("fileName", "HandsMobile-update.apk");
        Double expectedSizeDouble = call.getDouble("expectedSize", 0.0);
        long expectedSize = expectedSizeDouble != null && expectedSizeDouble > 0
            ? expectedSizeDouble.longValue()
            : 0L;

        if (url == null || !url.toLowerCase(Locale.US).startsWith("https://")) {
            call.reject("Update URL must start with https://");
            return;
        }

        String safeName = sanitizeApkFileName(rawName);
        Context ctx = getContext();

        if (downloadRunning.get()) {
            JSObject ret = new JSObject();
            ret.put("started", true);
            ret.put("needsPermission", false);
            ret.put("message", "Update download is already in progress.");
            call.resolve(ret);
            return;
        }

        // Android 8+ "Install unknown apps" permission check with automatic resume
        if (!canInstallPackagesCompat(ctx)) {
            pendingUrl = url;
            pendingFileName = safeName;
            pendingExpectedSize = expectedSize;

            emitProgress(
                "permission",
                0,
                0L,
                expectedSize,
                0L,
                safeName,
                "Allow 'Install from this source' in Android Settings to install the update.",
                null
            );

            try {
                Intent settingsIntent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + ctx.getPackageName())
                );
                startActivityForResult(call, settingsIntent, "handleInstallPermissionResult");
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("started", false);
                ret.put("needsPermission", true);
                ret.put("message", "Open Android Settings -> Install unknown apps -> Allow HandsMobile, then try again.");
                call.resolve(ret);
            }
            return;
        }

        startBackgroundDownload(call, url, safeName, expectedSize);
    }

    @ActivityCallback
    private void handleInstallPermissionResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        Context ctx = getContext();
        if (canInstallPackagesCompat(ctx) && !pendingUrl.isEmpty()) {
            startBackgroundDownload(call, pendingUrl, pendingFileName, pendingExpectedSize);
            return;
        }

        String msg = "Enable 'Allow from this source' for HandsMobile in Android Settings, then tap Update again.";
        emitProgress(
            "permission",
            0,
            0L,
            pendingExpectedSize,
            0L,
            pendingFileName,
            msg,
            null
        );
        JSObject ret = new JSObject();
        ret.put("started", false);
        ret.put("needsPermission", true);
        ret.put("message", msg);
        call.resolve(ret);
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        cancelRequested.set(true);
        JSObject ret = new JSObject();
        ret.put("cancelled", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void openDownloadedInstaller(PluginCall call) {
        Context ctx = getContext();
        File apkFile = lastVerifiedApkFile;
        if (apkFile == null || !apkFile.isFile()) {
            call.reject("No verified update APK is downloaded yet.");
            return;
        }
        if (!canInstallPackagesCompat(ctx)) {
            JSObject ret = new JSObject();
            ret.put("opened", false);
            ret.put("needsPermission", true);
            ret.put("message", "Enable 'Allow from this source' for HandsMobile first.");
            call.resolve(ret);
            return;
        }

        try {
            launchApkInstaller(ctx, apkFile);
            emitProgress(
                "installing",
                100,
                apkFile.length(),
                apkFile.length(),
                0L,
                apkFile.getName(),
                "Confirm the Android install prompt to finish updating.",
                null
            );
            JSObject ret = new JSObject();
            ret.put("opened", true);
            ret.put("needsPermission", false);
            ret.put("message", "Android installer opened.");
            call.resolve(ret);
        } catch (Exception e) {
            String msg = e.getMessage() != null ? e.getMessage() : "Could not open Android package installer.";
            emitProgress("error", 0, apkFile.length(), apkFile.length(), 0L, apkFile.getName(), msg, "installer");
            call.reject(msg, e);
        }
    }

    private void startBackgroundDownload(PluginCall call, String url, String safeName, long expectedSize) {
        if (!downloadRunning.compareAndSet(false, true)) {
            JSObject ret = new JSObject();
            ret.put("started", true);
            ret.put("needsPermission", false);
            ret.put("message", "Download is already in progress.");
            call.resolve(ret);
            return;
        }

        cancelRequested.set(false);
        lastVerifiedApkFile = null;

        emitProgress(
            "downloading",
            0,
            0L,
            expectedSize,
            0L,
            safeName,
            "Connecting to download server...",
            null
        );

        JSObject ret = new JSObject();
        ret.put("started", true);
        ret.put("needsPermission", false);
        ret.put("message", "Downloading update inside HandsMobile...");
        call.resolve(ret);

        final Context ctx = getContext();
        executor.execute(() -> runDownloadAndVerify(ctx, url, safeName, expectedSize));
    }

    private void runDownloadAndVerify(Context ctx, String url, String safeName, long expectedSize) {
        File updatesDir = new File(ctx.getCacheDir(), "updates");
        File partFile = new File(updatesDir, safeName + ".part");
        File finalFile = new File(updatesDir, safeName);
        HttpURLConnection conn = null;

        try {
            if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                throw new IOException("Could not create update cache directory.");
            }
            cleanupOldUpdates(updatesDir);

            conn = openHttpsFollowingRedirects(url);
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) {
                throw new IOException("Update server returned HTTP " + status + ".");
            }

            long contentLength = conn.getContentLengthLong();
            long totalBytes = contentLength > 0 ? contentLength : Math.max(0L, expectedSize);
            long receivedBytes = 0L;

            long startTimeMs = System.currentTimeMillis();
            long lastEmitMs = 0L;
            int lastPct = -1;

            byte[] buffer = new byte[32768];
            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 FileOutputStream fos = new FileOutputStream(partFile, false)) {
                int n;
                while ((n = in.read(buffer)) != -1) {
                    if (cancelRequested.get()) {
                        //noinspection ResultOfMethodCallIgnored
                        partFile.delete();
                        emitProgress(
                            "cancelled",
                            0,
                            receivedBytes,
                            totalBytes,
                            0L,
                            safeName,
                            "Update download cancelled.",
                            null
                        );
                        return;
                    }

                    fos.write(buffer, 0, n);
                    receivedBytes += n;

                    long now = System.currentTimeMillis();
                    int pct = totalBytes > 0
                        ? (int) Math.min(99L, (receivedBytes * 100L) / totalBytes)
                        : 0;

                    if (now - lastEmitMs >= 150L || (pct > lastPct && pct % 2 == 0)) {
                        long elapsedMs = Math.max(1L, now - startTimeMs);
                        long speed = (receivedBytes * 1000L) / elapsedMs;
                        lastEmitMs = now;
                        lastPct = pct;
                        emitProgress(
                            "downloading",
                            pct,
                            receivedBytes,
                            totalBytes,
                            speed,
                            safeName,
                            totalBytes > 0
                                ? "Downloading update (" + pct + "%)..."
                                : "Downloading update...",
                            null
                        );
                    }
                }
                fos.flush();
            }

            if (contentLength > 0 && receivedBytes != contentLength) {
                throw new IOException(
                    "Download ended early (" + receivedBytes + " of " + contentLength + " bytes)."
                );
            }
            if (receivedBytes < MIN_VALID_APK_BYTES || !hasZipMagicHeader(partFile)) {
                throw new IOException("Downloaded file is not a valid Android APK archive.");
            }

            if (finalFile.exists() && !finalFile.delete()) {
                throw new IOException("Could not replace previous cached APK file.");
            }
            if (!partFile.renameTo(finalFile)) {
                throw new IOException("Could not finalize downloaded APK file.");
            }

            emitProgress(
                "verifying",
                100,
                receivedBytes,
                receivedBytes,
                0L,
                safeName,
                "Verifying APK package ID, build number & signing certificate...",
                null
            );

            ConflictCheckResult check = inspectApkCompatibility(ctx, finalFile);
            if (!check.compatible) {
                // Keep corrupt file deleted; if key/downgrade mismatch, delete so stale file isn't reused
                //noinspection ResultOfMethodCallIgnored
                finalFile.delete();
                emitProgress(
                    "error",
                    0,
                    receivedBytes,
                    receivedBytes,
                    0L,
                    safeName,
                    check.message,
                    check.conflictReason
                );
                return;
            }

            lastVerifiedApkFile = finalFile;

            emitProgress(
                "ready",
                100,
                receivedBytes,
                receivedBytes,
                0L,
                safeName,
                "Verified APK — opening Android package installer...",
                null
            );

            launchApkInstaller(ctx, finalFile);

            emitProgress(
                "installing",
                100,
                receivedBytes,
                receivedBytes,
                0L,
                safeName,
                "Confirm the Android install prompt to finish updating HandsMobile.",
                null
            );
        } catch (Throwable t) {
            //noinspection ResultOfMethodCallIgnored
            partFile.delete();
            String msg = t.getMessage() != null && !t.getMessage().trim().isEmpty()
                ? t.getMessage().trim()
                : "Failed to download APK update.";
            emitProgress("error", 0, 0L, expectedSize, 0L, safeName, msg, "network");
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
            downloadRunning.set(false);
        }
    }

    private static final class ConflictCheckResult {
        final boolean compatible;
        final String conflictReason;
        final String message;

        ConflictCheckResult(boolean compatible, String conflictReason, String message) {
            this.compatible = compatible;
            this.conflictReason = conflictReason;
            this.message = message;
        }
    }

    private ConflictCheckResult inspectApkCompatibility(Context ctx, File apkFile) {
        try {
            PackageManager pm = ctx.getPackageManager();
            int flags = getSigningFlags();
            PackageInfo archiveInfo = pm.getPackageArchiveInfo(apkFile.getAbsolutePath(), flags);
            if (archiveInfo == null || archiveInfo.packageName == null) {
                return new ConflictCheckResult(
                    false,
                    "corrupt",
                    "Could not parse downloaded APK package. Check your connection and try again."
                );
            }

            String installedPkg = ctx.getPackageName();
            if (!installedPkg.equals(archiveInfo.packageName)) {
                return new ConflictCheckResult(
                    false,
                    "package",
                    "Package conflict blocked: installed app is "
                        + installedPkg
                        + " but downloaded APK is "
                        + archiveInfo.packageName
                        + "."
                );
            }

            PackageInfo installedInfo = getInstalledPackageInfo(ctx);
            long installedCode = getVersionCodeCompat(installedInfo);
            long incomingCode = getVersionCodeCompat(archiveInfo);
            if (incomingCode > 0 && installedCode > 0 && incomingCode < installedCode) {
                return new ConflictCheckResult(
                    false,
                    "downgrade",
                    "Downgrade blocked: downloaded Build #"
                        + incomingCode
                        + " is older than installed Build #"
                        + installedCode
                        + "."
                );
            }

            String installedSig = extractSigningSha256(installedInfo);
            String incomingSig = extractSigningSha256(archiveInfo);
            if (!installedSig.isEmpty() && !incomingSig.isEmpty() && !installedSig.equalsIgnoreCase(incomingSig)) {
                return new ConflictCheckResult(
                    false,
                    "signature",
                    "Package conflict prevented: the downloaded APK is signed with a different key ("
                        + shortFingerprint(incomingSig)
                        + ") than your installed build ("
                        + shortFingerprint(installedSig)
                        + "). Uninstall the existing copy first or keep using builds signed with the same keystore."
                );
            }

            return new ConflictCheckResult(true, null, "Compatible");
        } catch (Throwable t) {
            return new ConflictCheckResult(
                false,
                "corrupt",
                "APK verification failed: " + (t.getMessage() != null ? t.getMessage() : "unknown error")
            );
        }
    }

    private void launchApkInstaller(Context ctx, File apkFile) throws Exception {
        Uri contentUri = FileProvider.getUriForFile(
            ctx,
            ctx.getPackageName() + ".fileprovider",
            apkFile
        );
        Intent installIntent = new Intent(Intent.ACTION_VIEW);
        installIntent.setDataAndType(contentUri, "application/vnd.android.package-archive");
        installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        installIntent.putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true);
        ctx.startActivity(installIntent);
    }

    private void emitProgress(
        String stage,
        int progress,
        long downloadedBytes,
        long totalBytes,
        long speedBytesPerSec,
        String fileName,
        String message,
        String conflictReason
    ) {
        JSObject evt = new JSObject();
        evt.put("stage", stage);
        evt.put("progress", Math.max(0, Math.min(100, progress)));
        evt.put("downloadedBytes", downloadedBytes);
        evt.put("totalBytes", totalBytes);
        evt.put("speedBytesPerSec", speedBytesPerSec);
        evt.put("fileName", fileName != null ? fileName : "");
        evt.put("message", message != null ? message : "");
        if (conflictReason != null) {
            evt.put("conflictReason", conflictReason);
        }
        notifyListeners("updateProgress", evt);
    }

    private static HttpURLConnection openHttpsFollowingRedirects(String rawUrl) throws IOException {
        String current = rawUrl;
        for (int hop = 0; hop < MAX_REDIRECTS; hop++) {
            if (!current.toLowerCase(Locale.US).startsWith("https://")) {
                throw new IOException("Blocked non-HTTPS update redirect.");
            }
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(25000);
            conn.setReadTimeout(60000);
            conn.setRequestProperty("User-Agent", "HandsMobile-Android-Updater/1.0");
            conn.setRequestProperty("Accept", "application/vnd.android.package-archive,application/octet-stream,*/*");

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                || code == HttpURLConnection.HTTP_MOVED_TEMP
                || code == HttpURLConnection.HTTP_SEE_OTHER
                || code == 307
                || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.trim().isEmpty()) {
                    throw new IOException("Redirect without Location header.");
                }
                current = new URL(new URL(current), location).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("Too many HTTP redirects while downloading APK.");
    }

    private static void cleanupOldUpdates(File updatesDir) {
        File[] files = updatesDir.listFiles();
        if (files == null) return;
        for (File f : files) {
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
    }

    private static boolean hasZipMagicHeader(File file) {
        byte[] magic = new byte[4];
        try (FileInputStream fis = new FileInputStream(file)) {
            int n = fis.read(magic);
            return n == 4 && magic[0] == 'P' && magic[1] == 'K' && magic[2] == 0x03 && magic[3] == 0x04;
        } catch (IOException ignored) {
            return false;
        }
    }

    private static boolean canInstallPackagesCompat(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return ctx.getPackageManager().canRequestPackageInstalls();
        }
        return true;
    }

    private static int getSigningFlags() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return PackageManager.GET_SIGNING_CERTIFICATES | getLegacySignatureFlag();
        }
        return getLegacySignatureFlag();
    }

    @SuppressWarnings("deprecation")
    private static int getLegacySignatureFlag() {
        return PackageManager.GET_SIGNATURES;
    }

    private static PackageInfo getInstalledPackageInfo(Context ctx) throws PackageManager.NameNotFoundException {
        return ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), getSigningFlags());
    }

    @SuppressWarnings("deprecation")
    private static long getVersionCodeCompat(PackageInfo info) {
        if (info == null) return 0L;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return info.getLongVersionCode();
        }
        return info.versionCode;
    }

    @SuppressWarnings("deprecation")
    private static String extractSigningSha256(PackageInfo info) {
        if (info == null) return "";
        try {
            Signature[] sigs = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && info.signingInfo != null) {
                SigningInfo si = info.signingInfo;
                sigs = si.hasMultipleSigners() ? si.getApkContentsSigners() : si.getSigningCertificateHistory();
                if (sigs == null || sigs.length == 0) {
                    sigs = si.getApkContentsSigners();
                }
            }
            if ((sigs == null || sigs.length == 0) && info.signatures != null) {
                sigs = info.signatures;
            }
            if (sigs == null || sigs.length == 0 || sigs[0] == null) {
                return "";
            }
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(sigs[0].toByteArray());
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                hex.append(String.format(Locale.US, "%02x", b & 0xff));
            }
            return hex.toString();
        } catch (Throwable ignored) {
            return "";
        }
    }

    private static String shortFingerprint(String sha256) {
        if (sha256 == null || sha256.length() < 12) return sha256 == null ? "" : sha256;
        return sha256.substring(0, 12).toUpperCase(Locale.US);
    }

    private static String sanitizeApkFileName(String rawName) {
        String safe = (rawName == null ? "HandsMobile-update.apk" : rawName).replaceAll("[^A-Za-z0-9._-]", "_");
        if (safe.isEmpty()) {
            safe = "HandsMobile-update.apk";
        }
        if (!safe.toLowerCase(Locale.US).endsWith(".apk")) {
            safe = safe + ".apk";
        }
        return safe;
    }

    @Override
    protected void handleOnDestroy() {
        cancelRequested.set(true);
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}

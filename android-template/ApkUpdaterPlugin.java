package com.handsmobile.app;

import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;

@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdaterPlugin extends Plugin {
    private long activeDownloadId = -1L;
    private File activeApkFile = null;
    private BroadcastReceiver receiver = null;

    @PluginMethod
    public void getAppVersion(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageInfo info = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            JSObject ret = new JSObject();
            ret.put("version", info.versionName != null ? info.versionName : "1.0.0");
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                ret.put("build", info.getLongVersionCode());
            } else {
                ret.put("build", info.versionCode);
            }
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not read installed app version.", e);
        }
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String url = call.getString("url", "");
        String rawName = call.getString("fileName", "HandsMobile-update.apk");
        if (url == null || !url.startsWith("https://")) {
            call.reject("Update URL must start with https://");
            return;
        }
        String safeName = rawName.replaceAll("[^A-Za-z0-9._-]", "_");
        if (!safeName.toLowerCase().endsWith(".apk")) {
            safeName = safeName + ".apk";
        }

        Context ctx = getContext();

        // Check Android 8+ "Install unknown apps" permission first
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (!ctx.getPackageManager().canRequestPackageInstalls()) {
                Intent settingsIntent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + ctx.getPackageName())
                );
                settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(settingsIntent);

                JSObject ret = new JSObject();
                ret.put("started", false);
                ret.put("needsPermission", true);
                ret.put("message", "Enable 'Allow from this source' for HandsMobile, then tap Download & Install again.");
                call.resolve(ret);
                return;
            }
        }

        try {
            File targetDir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (targetDir == null) {
                call.reject("Storage directory unavailable.");
                return;
            }
            if (!targetDir.exists()) {
                //noinspection ResultOfMethodCallIgnored
                targetDir.mkdirs();
            }
            File targetFile = new File(targetDir, safeName);
            if (targetFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                targetFile.delete();
            }

            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
            req.setTitle("HandsMobile Update");
            req.setDescription("Downloading " + safeName);
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            req.setMimeType("application/vnd.android.package-archive");
            req.setDestinationUri(Uri.fromFile(targetFile));

            DownloadManager dm = (DownloadManager) ctx.getSystemService(Context.DOWNLOAD_SERVICE);
            if (dm == null) {
                call.reject("Android DownloadManager is unavailable.");
                return;
            }

            unregisterReceiverQuietly(ctx);
            activeApkFile = targetFile;
            activeDownloadId = dm.enqueue(req);

            receiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    long completedId = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L);
                    if (completedId != activeDownloadId) return;
                    unregisterReceiverQuietly(context);
                    if (activeApkFile != null && activeApkFile.exists()) {
                        launchApkInstaller(context, activeApkFile);
                    }
                }
            };

            IntentFilter filter = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
            ContextCompat.registerReceiver(ctx, receiver, filter, ContextCompat.RECEIVER_EXPORTED);

            JSObject ret = new JSObject();
            ret.put("started", true);
            ret.put("needsPermission", false);
            ret.put("message", "Downloading update — Android installer will open when finished.");
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to download APK update.", e);
        }
    }

    private void launchApkInstaller(Context ctx, File apkFile) {
        try {
            Uri contentUri = FileProvider.getUriForFile(
                ctx,
                ctx.getPackageName() + ".fileprovider",
                apkFile
            );
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(contentUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(installIntent);
        } catch (Exception ignored) {
            // User can still tap the completed download notification
        }
    }

    private void unregisterReceiverQuietly(Context ctx) {
        if (receiver != null) {
            try {
                ctx.unregisterReceiver(receiver);
            } catch (Exception ignored) {
            }
            receiver = null;
        }
    }

    @Override
    protected void handleOnDestroy() {
        unregisterReceiverQuietly(getContext());
        super.handleOnDestroy();
    }
}

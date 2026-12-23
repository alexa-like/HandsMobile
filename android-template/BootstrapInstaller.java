package ai.handsmb;

import android.content.Context;
import android.os.Build;
import android.system.Os;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Downloads, verifies, extracts, relocates, and configures the Termux Linux bootstrap
 * directly inside /data/data/ai.handsmb/files/usr with targetSdk 28 compatibility.
 */
public final class BootstrapInstaller {
    public interface Listener {
        void onProgress(String stage, int progress, String message, String logLine);
    }

    public static final String PREFIX_PATH = "/data/data/" + TermuxRelocation.APP_PKG + "/files/usr";
    public static final String HOME_PATH = "/data/data/" + TermuxRelocation.APP_PKG + "/files/home";
    public static final String WORKSPACE_PATH = HOME_PATH + "/workspace";
    public static final String MARKER_FILENAME = ".handsmobile-bootstrap-v1";

    private static final String RELEASES_API =
        "https://api.github.com/repos/termux/termux-packages/releases?per_page=15";
    private static final String RELEASES_LATEST_WEB =
        "https://github.com/termux/termux-packages/releases";

    private BootstrapInstaller() {}

    public static String resolveTermuxArch() {
        String[] abis = Build.SUPPORTED_ABIS;
        if (abis != null) {
            for (String abi : abis) {
                if ("arm64-v8a".equals(abi)) return "aarch64";
                if ("armeabi-v7a".equals(abi)) return "arm";
                if ("x86_64".equals(abi)) return "x86_64";
                if ("x86".equals(abi)) return "i686";
            }
        }
        return "aarch64";
    }

    public static boolean isBootstrapped(Context ctx) {
        File usr = new File(ctx.getFilesDir(), "usr");
        File bash = new File(usr, "bin/bash");
        File marker = new File(usr, MARKER_FILENAME);
        return bash.isFile() && bash.canExecute() && marker.isFile();
    }

    public static Map<String, String> buildShellEnv(Context ctx) {
        Map<String, String> env = new HashMap<>(System.getenv());
        env.put("PREFIX", PREFIX_PATH);
        env.put("HOME", HOME_PATH);
        env.put("TMPDIR", PREFIX_PATH + "/tmp");
        env.put("TERM", "xterm-256color");
        env.put("LANG", "en_US.UTF-8");
        env.put("LD_LIBRARY_PATH", PREFIX_PATH + "/lib");
        env.put("PATH", PREFIX_PATH + "/bin:/system/bin:/system/xbin");
        env.put("SHELL", PREFIX_PATH + "/bin/sh");
        env.put("npm_config_script_shell", PREFIX_PATH + "/bin/sh");
        env.put("SSL_CERT_FILE", PREFIX_PATH + "/etc/tls/cert.pem");
        env.put("CURL_CA_BUNDLE", PREFIX_PATH + "/etc/tls/cert.pem");
        env.put("npm_config_cache", HOME_PATH + "/.npm");
        env.put("HANDSMOBILE_APK", ctx.getPackageCodePath());
        try {
            RelocationServer relocServer = RelocationServer.ensureStarted();
            env.put("HANDSMOBILE_RELOC_URL", relocServer.getRelocateUrl());
            env.put("HANDSMOBILE_RELOC_HEALTH_URL", relocServer.getHealthUrl());
            env.put("HANDSMOBILE_RELOC_TOKEN", relocServer.getToken());
        } catch (Throwable ignored) {
            // Hook script falls back to isolated app_process if server unavailable
        }
        return env;
    }

    public static void install(Context ctx, boolean forceReinstall, Listener listener) throws Exception {
        String arch = resolveTermuxArch();
        File filesDir = ctx.getFilesDir();
        File usrDir = new File(filesDir, "usr");
        File homeDir = new File(filesDir, "home");
        File workspaceDir = new File(homeDir, "workspace");

        // Ensure canonical directories exist
        if (!homeDir.exists()) //noinspection ResultOfMethodCallIgnored
            homeDir.mkdirs();
        if (!workspaceDir.exists()) //noinspection ResultOfMethodCallIgnored
            workspaceDir.mkdirs();

        boolean needsBootstrapExtract = forceReinstall
            || !new File(usrDir, "bin/bash").isFile()
            || !new File(usrDir, "bin/curl").isFile()
            || !new File(usrDir, "bin/dpkg-deb").isFile();

        if (needsBootstrapExtract) {
            emit(listener, "resolve", 4, "Resolving latest Termux " + arch + " bootstrap release...", null);
            ReleaseAsset asset = resolveLatestBootstrapAsset(arch);
            emit(
                listener,
                "download",
                8,
                "Downloading " + asset.fileName + " (" + asset.tagName + ")...",
                "Bootstrap: " + asset.downloadUrl
            );

            File cacheZip = new File(ctx.getCacheDir(), asset.fileName);
            downloadWithProgress(asset.downloadUrl, cacheZip, asset.sha256, listener);

            try {
                emit(listener, "extract", 48, "Extracting & relocating binaries to " + TermuxRelocation.APP_PKG + "...", null);
                if (forceReinstall && usrDir.exists()) {
                    deleteRecursive(usrDir);
                }
                if (!usrDir.exists() && !usrDir.mkdirs()) {
                    throw new IOException("Could not create usr directory: " + usrDir.getAbsolutePath());
                }
                extractAndRelocateBootstrap(cacheZip, usrDir, listener);
            } finally {
                //noinspection ResultOfMethodCallIgnored
                cacheZip.delete();
            }
        } else {
            emit(listener, "extract", 58, "Base Linux runtime already extracted; updating hooks & tools...", null);
        }

        emit(listener, "configure", 62, "Configuring apt/dpkg package relocator & environment...", null);
        installRelocationHooksAndWrapper(ctx, usrDir, homeDir);

        emit(listener, "configure", 66, "Verifying on-device .deb relocator service...", null);
        runShellChecked(
            ctx,
            "curl -fsS --noproxy '*' -H \"Authorization: Bearer $HANDSMOBILE_RELOC_TOKEN\" \"$HANDSMOBILE_RELOC_HEALTH_URL\"",
            homeDir,
            line -> emit(listener, "configure", 68, "Relocator check: " + line, line)
        );

        emit(listener, "packages", 70, "Updating package index (apt-get update)...", null);
        runShellStreaming(
            ctx,
            "DEBIAN_FRONTEND=noninteractive dpkg --configure -a || true",
            homeDir,
            line -> emit(listener, "packages", 71, "Checking package database...", line)
        );
        runShellChecked(
            ctx,
            "apt-get update",
            homeDir,
            line -> emit(listener, "packages", 74, "Updating package index...", line)
        );

        emit(listener, "packages", 76, "Upgrading base Linux packages...", null);
        runShellChecked(
            ctx,
            "DEBIAN_FRONTEND=noninteractive apt-get upgrade -y -o Dpkg::Options::=\"--force-confdef\" -o Dpkg::Options::=\"--force-confold\"",
            homeDir,
            line -> emit(listener, "packages", 82, "Upgrading base packages...", line)
        );

        emit(listener, "packages", 82, "Installing git, Node.js LTS (with npm), Python, curl & ripgrep...", null);
        // Note: In Termux repositories, npm is bundled inside nodejs-lts or nodejs (mutually exclusive).
        // Never request a separate "npm" apt package alongside nodejs-lts/nodejs.
        int installCode = runShellStreaming(
            ctx,
            "DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "
                + "-o Dpkg::Options::=\"--force-confdef\" -o Dpkg::Options::=\"--force-confold\" "
                + "git nodejs-lts python curl ripgrep openssh",
            homeDir,
            line -> emit(listener, "packages", 88, "Installing toolchain...", line)
        );
        if (installCode != 0) {
            emit(listener, "packages", 86, "Retrying toolchain install with standard nodejs package...", null);
            runShellStreaming(
                ctx,
                "DEBIAN_FRONTEND=noninteractive apt-get remove -y nodejs-lts >/dev/null 2>&1 || true",
                homeDir,
                null
            );
            runShellChecked(
                ctx,
                "DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "
                    + "-o Dpkg::Options::=\"--force-confdef\" -o Dpkg::Options::=\"--force-confold\" "
                    + "git nodejs python curl ripgrep openssh",
                homeDir,
                line -> emit(listener, "packages", 90, "Installing toolchain...", line)
            );
        }

        emit(listener, "verify", 92, "Relocating Node.js/npm shims and verifying toolchain...", null);
        repairNodeNpmShims(usrDir);

        int verifyCode = runShellStreaming(
            ctx,
            "command -v git >/dev/null && command -v node >/dev/null && command -v npm >/dev/null && command -v python3 >/dev/null "
                + "&& git --version && node --version && npm --version && python3 --version",
            workspaceDir,
            line -> emit(listener, "verify", 95, "Verified: " + line, line)
        );

        if (verifyCode != 0) {
            emit(listener, "verify", 94, "npm or Node.js tool missing — diagnosing and repairing...", null);
            runShellStreaming(
                ctx,
                "echo \"[diag] which node: $(command -v node || echo missing)\"; "
                    + "echo \"[diag] which npm: $(command -v npm || echo missing)\"; "
                    + "ls -la \"$PREFIX/bin/node\" \"$PREFIX/bin/npm\" \"$PREFIX/bin/npx\" 2>&1 || true; "
                    + "ls -la \"$PREFIX/lib/node_modules\" 2>&1 || true; "
                    + "dpkg -l 'node*' 2>&1 || true",
                homeDir,
                line -> emit(listener, "verify", 95, line, line)
            );

            // Reinstall nodejs-lts cleanly so bundled npm bin/lib entries are restored & relocated
            int repairCode = runShellStreaming(
                ctx,
                "DEBIAN_FRONTEND=noninteractive dpkg --configure -a || true; "
                    + "DEBIAN_FRONTEND=noninteractive apt-get install -y --reinstall --no-install-recommends "
                    + "-o Dpkg::Options::=\"--force-confdef\" -o Dpkg::Options::=\"--force-confold\" nodejs-lts",
                homeDir,
                line -> emit(listener, "verify", 96, "Repairing Node.js LTS: " + line, line)
            );
            if (repairCode != 0) {
                runShellStreaming(
                    ctx,
                    "DEBIAN_FRONTEND=noninteractive apt-get remove -y nodejs-lts >/dev/null 2>&1 || true; "
                        + "DEBIAN_FRONTEND=noninteractive apt-get install -y --reinstall --no-install-recommends "
                        + "-o Dpkg::Options::=\"--force-confdef\" -o Dpkg::Options::=\"--force-confold\" nodejs",
                    homeDir,
                    line -> emit(listener, "verify", 96, "Repairing Node.js: " + line, line)
                );
            }
            repairNodeNpmShims(usrDir);

            // Final fallback: link bundled npm-cli.js directly if npm package exists under lib/node_modules/npm
            runShellStreaming(
                ctx,
                "if ! command -v npm >/dev/null && [ -f \"$PREFIX/lib/node_modules/npm/bin/npm-cli.js\" ]; then "
                    + "ln -sf \"$PREFIX/lib/node_modules/npm/bin/npm-cli.js\" \"$PREFIX/bin/npm\" && chmod 0755 \"$PREFIX/bin/npm\"; "
                    + "fi; "
                    + "if ! command -v npx >/dev/null && [ -f \"$PREFIX/lib/node_modules/npm/bin/npx-cli.js\" ]; then "
                    + "ln -sf \"$PREFIX/lib/node_modules/npm/bin/npx-cli.js\" \"$PREFIX/bin/npx\" && chmod 0755 \"$PREFIX/bin/npx\"; "
                    + "fi",
                homeDir,
                line -> emit(listener, "verify", 97, line, line)
            );
        }

        // Verify all 4 tools explicitly with clear missing-tool error message
        int finalCode = runShellStreaming(
            ctx,
            "MISSING=\"\"; "
                + "command -v git >/dev/null || MISSING=\"$MISSING git\"; "
                + "command -v node >/dev/null || MISSING=\"$MISSING node\"; "
                + "command -v npm >/dev/null || MISSING=\"$MISSING npm\"; "
                + "command -v python3 >/dev/null || MISSING=\"$MISSING python3\"; "
                + "if [ -n \"$MISSING\" ]; then echo \"Missing required tools:$MISSING\" >&2; exit 127; fi; "
                + "git --version && node --version && npm --version && python3 --version",
            workspaceDir,
            line -> emit(listener, "verify", 99, "Verified: " + line, line)
        );
        if (finalCode != 0) {
            throw new IOException(
                "Toolchain verification failed (exit " + finalCode
                    + "). Tap Clean Reinstall in Settings → Phone Linux to rebuild the runtime."
            );
        }

        File marker = new File(usrDir, MARKER_FILENAME);
        try (FileOutputStream fos = new FileOutputStream(marker, false)) {
            fos.write(("arch=" + arch + "\npkg=" + TermuxRelocation.APP_PKG + "\n").getBytes(StandardCharsets.UTF_8));
        }

        emit(listener, "ready", 100, "Built-in Phone Linux environment ready!", "Setup complete.");
    }

    private static void repairNodeNpmShims(File usrDir) {
        String[] relPaths = new String[] {
            "bin/node",
            "bin/npm",
            "bin/npx",
            "bin/corepack",
            "lib/node_modules/npm/bin/npm-cli.js",
            "lib/node_modules/npm/bin/npx-cli.js"
        };
        for (String rel : relPaths) {
            File target = new File(usrDir, rel);
            if (!target.exists() && !TermuxRelocation.isSymlink(target)) {
                continue;
            }
            try {
                if (TermuxRelocation.isSymlink(target)) {
                    String linkDest = Os.readlink(target.getAbsolutePath());
                    String relocatedDest = TermuxRelocation.replacePackageString(linkDest);
                    if (!relocatedDest.equals(linkDest)) {
                        //noinspection ResultOfMethodCallIgnored
                        target.delete();
                        Os.symlink(relocatedDest, target.getAbsolutePath());
                    }
                }
                if (target.isFile()) {
                    TermuxRelocation.relocateFileContents(target);
                    Os.chmod(target.getAbsolutePath(), 0755);
                }
            } catch (Throwable ignored) {
                // Best-effort repair for individual Node/npm shim entries
            }
        }
        File npmModulesDir = new File(usrDir, "lib/node_modules/npm");
        if (npmModulesDir.isDirectory()) {
            try {
                TermuxRelocation.relocateTree(npmModulesDir);
            } catch (Throwable ignored) {
                // Best-effort relocation sweep
            }
        }
    }

    private static void emit(Listener listener, String stage, int progress, String message, String logLine) {
        if (listener != null) {
            listener.onProgress(stage, progress, message, logLine);
        }
    }

    private static final class ReleaseAsset {
        final String tagName;
        final String fileName;
        final String downloadUrl;
        final String sha256;

        ReleaseAsset(String tagName, String fileName, String downloadUrl, String sha256) {
            this.tagName = tagName;
            this.fileName = fileName;
            this.downloadUrl = downloadUrl;
            this.sha256 = sha256;
        }
    }

    private static ReleaseAsset resolveLatestBootstrapAsset(String arch) throws Exception {
        String expectedAssetName = "bootstrap-" + arch + ".zip";

        // Primary: GitHub Releases JSON API
        try {
            String json = httpGetText(RELEASES_API, "application/vnd.github+json");
            JSONArray releases = new JSONArray(json);
            for (int i = 0; i < releases.length(); i++) {
                JSONObject rel = releases.optJSONObject(i);
                if (rel == null || rel.optBoolean("draft", false)) continue;
                String tag = rel.optString("tag_name", "");
                if (!tag.startsWith("bootstrap-")) continue;

                JSONArray assets = rel.optJSONArray("assets");
                if (assets == null) continue;

                String checksumUrl = null;
                JSONObject matchedAsset = null;
                for (int j = 0; j < assets.length(); j++) {
                    JSONObject asset = assets.optJSONObject(j);
                    if (asset == null) continue;
                    String name = asset.optString("name", "");
                    if (expectedAssetName.equals(name)) {
                        matchedAsset = asset;
                    } else if ("CHECKSUMS-sha256.txt".equals(name)) {
                        checksumUrl = asset.optString("browser_download_url", null);
                    }
                }

                if (matchedAsset != null) {
                    String dlUrl = matchedAsset.optString("browser_download_url", "");
                    if (!dlUrl.isEmpty()) {
                        String sha = parseDigestField(matchedAsset.optString("digest", ""));
                        if (sha == null && checksumUrl != null) {
                            sha = fetchChecksumForFile(checksumUrl, expectedAssetName);
                        }
                        return new ReleaseAsset(tag, expectedAssetName, dlUrl, sha);
                    }
                }
            }
        } catch (Exception ignored) {
            // Fall through to HTML release lookup when API rate limit hits
        }

        // Fallback: HTML release page scraping (no API rate limit)
        String html = httpGetText(RELEASES_LATEST_WEB, "text/html");
        Pattern p = Pattern.compile("/termux/termux-packages/releases/tag/(bootstrap-[^\"'\\s<>]+)");
        Matcher m = p.matcher(html);
        if (m.find()) {
            String tag = m.group(1);
            String encodedTag = tag.replace("+", "%2B");
            String dlUrl =
                "https://github.com/termux/termux-packages/releases/download/" + encodedTag + "/" + expectedAssetName;
            String checksumUrl =
                "https://github.com/termux/termux-packages/releases/download/" + encodedTag + "/CHECKSUMS-sha256.txt";
            String sha = fetchChecksumForFile(checksumUrl, expectedAssetName);
            return new ReleaseAsset(tag, expectedAssetName, dlUrl, sha);
        }

        throw new IOException("Could not find a Termux bootstrap release for architecture: " + arch);
    }

    private static String parseDigestField(String digest) {
        if (digest != null && digest.toLowerCase(Locale.US).startsWith("sha256:")) {
            return digest.substring("sha256:".length()).trim().toLowerCase(Locale.US);
        }
        return null;
    }

    private static String fetchChecksumForFile(String url, String fileName) {
        try {
            String text = httpGetText(url, "text/plain");
            for (String line : text.split("\n")) {
                String trimmed = line.trim();
                if (trimmed.endsWith(fileName)) {
                    String[] parts = trimmed.split("\\s+");
                    if (parts.length >= 2 && parts[0].matches("[0-9a-fA-F]{64}")) {
                        return parts[0].toLowerCase(Locale.US);
                    }
                }
            }
        } catch (Exception ignored) {
            // Optional if checksum asset unavailable
        }
        return null;
    }

    private static HttpURLConnection openFollowingRedirects(String rawUrl, String accept) throws IOException {
        String current = rawUrl;
        for (int hop = 0; hop < 8; hop++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(60000);
            conn.setRequestProperty("User-Agent", "HandsMobile-Android");
            if (accept != null) {
                conn.setRequestProperty("Accept", accept);
            }
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                || code == HttpURLConnection.HTTP_MOVED_TEMP
                || code == HttpURLConnection.HTTP_SEE_OTHER
                || code == 307
                || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.isEmpty()) {
                    throw new IOException("Redirect without Location header from " + current);
                }
                current = new URL(new URL(current), location).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("Too many HTTP redirects downloading " + rawUrl);
    }

    private static String httpGetText(String url, String accept) throws IOException {
        HttpURLConnection conn = openFollowingRedirects(url, accept);
        try {
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) {
                throw new IOException("HTTP " + status + " fetching " + url);
            }
            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                }
                return new String(out.toByteArray(), StandardCharsets.UTF_8);
            }
        } finally {
            conn.disconnect();
        }
    }

    private static void downloadWithProgress(
        String url,
        File destFile,
        String expectedSha256,
        Listener listener
    ) throws Exception {
        HttpURLConnection conn = openFollowingRedirects(url, "application/octet-stream");
        try {
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) {
                throw new IOException("Failed to download bootstrap: HTTP " + status);
            }
            long total = conn.getContentLengthLong();
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[32768];
            long received = 0;
            int lastPct = 8;

            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 FileOutputStream fos = new FileOutputStream(destFile, false)) {
                int n;
                while ((n = in.read(buf)) != -1) {
                    fos.write(buf, 0, n);
                    md.update(buf, 0, n);
                    received += n;
                    if (total > 0) {
                        int pct = 8 + (int) Math.min(37, (received * 37L) / total);
                        if (pct >= lastPct + 2) {
                            lastPct = pct;
                            int mbDown = (int) (received / (1024 * 1024));
                            int mbTotal = (int) Math.max(1, total / (1024 * 1024));
                            emit(listener, "download", pct, "Downloading bootstrap (" + mbDown + " / " + mbTotal + " MB)...", null);
                        }
                    }
                }
            }

            if (expectedSha256 != null && !expectedSha256.isEmpty()) {
                byte[] digest = md.digest();
                StringBuilder hex = new StringBuilder(digest.length * 2);
                for (byte b : digest) {
                    hex.append(String.format(Locale.US, "%02x", b & 0xff));
                }
                String actual = hex.toString();
                if (!expectedSha256.equalsIgnoreCase(actual)) {
                    throw new IOException("Bootstrap SHA-256 verification failed.");
                }
            }
        } finally {
            conn.disconnect();
        }
    }

    private static void extractAndRelocateBootstrap(File zipFile, File usrDir, Listener listener) throws Exception {
        String canonicalUsr = usrDir.getCanonicalPath();
        byte[] symlinksContent = null;
        int entryCount = 0;

        try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(zipFile)))) {
            ZipEntry entry;
            byte[] buf = new byte[32768];
            while ((entry = zis.getNextEntry()) != null) {
                String rawName = entry.getName();
                if (rawName == null || rawName.isEmpty()) {
                    zis.closeEntry();
                    continue;
                }
                while (rawName.startsWith("./")) {
                    rawName = rawName.substring(2);
                }
                if ("SYMLINKS.txt".equals(rawName)) {
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    int n;
                    while ((n = zis.read(buf)) != -1) {
                        baos.write(buf, 0, n);
                    }
                    symlinksContent = baos.toByteArray();
                    zis.closeEntry();
                    continue;
                }

                String relName = TermuxRelocation.replacePackageString(rawName);
                File target = new File(usrDir, relName);
                String canonicalTarget = target.getCanonicalPath();
                if (!canonicalTarget.equals(canonicalUsr)
                    && !canonicalTarget.startsWith(canonicalUsr + File.separator)) {
                    throw new IOException("Blocked unsafe zip entry path: " + rawName);
                }

                if (entry.isDirectory()) {
                    if (!target.exists() && !target.mkdirs()) {
                        throw new IOException("Could not create directory: " + target.getAbsolutePath());
                    }
                } else {
                    File parent = target.getParentFile();
                    if (parent != null && !parent.exists() && !parent.mkdirs()) {
                        throw new IOException("Could not create parent dir: " + parent.getAbsolutePath());
                    }
                    if (target.exists() || TermuxRelocation.isSymlink(target)) {
                        //noinspection ResultOfMethodCallIgnored
                        target.delete();
                    }
                    try (BufferedOutputStream bos = new BufferedOutputStream(new FileOutputStream(target, false))) {
                        int n;
                        while ((n = zis.read(buf)) != -1) {
                            bos.write(buf, 0, n);
                        }
                    }

                    TermuxRelocation.relocateFileContents(target);
                    boolean exec = shouldBeExecutable(relName, target);
                    try {
                        Os.chmod(target.getAbsolutePath(), exec ? 0755 : 0644);
                    } catch (Throwable ignored) {
                        // Best-effort permission bit
                    }
                }

                entryCount++;
                if (entryCount % 250 == 0) {
                    emit(listener, "extract", 52, "Extracting & relocating Linux packages (" + entryCount + " files)...", null);
                }
                zis.closeEntry();
            }
        }

        if (symlinksContent != null) {
            emit(listener, "extract", 58, "Linking Unix symlinks...", null);
            String text = new String(symlinksContent, StandardCharsets.UTF_8);
            String[] lines = text.split("\r?\n");
            for (String line : lines) {
                if (line.trim().isEmpty()) continue;
                int arrowIdx = line.indexOf('\u2190');
                if (arrowIdx <= 0) continue;

                String linkTarget = TermuxRelocation.replacePackageString(line.substring(0, arrowIdx));
                String linkRelPath = TermuxRelocation.replacePackageString(line.substring(arrowIdx + 1));
                while (linkRelPath.startsWith("./")) {
                    linkRelPath = linkRelPath.substring(2);
                }

                File linkFile = new File(usrDir, linkRelPath);
                String canonicalLink = linkFile.getCanonicalPath();
                if (!canonicalLink.startsWith(canonicalUsr + File.separator)) {
                    continue;
                }
                File parent = linkFile.getParentFile();
                if (parent != null && !parent.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    parent.mkdirs();
                }
                if (linkFile.exists() || TermuxRelocation.isSymlink(linkFile)) {
                    //noinspection ResultOfMethodCallIgnored
                    linkFile.delete();
                }
                Os.symlink(linkTarget, linkFile.getAbsolutePath());
            }
        }
    }

    private static boolean shouldBeExecutable(String relPath, File file) {
        if (relPath.startsWith("bin/")
            || relPath.startsWith("sbin/")
            || relPath.startsWith("libexec/")
            || relPath.startsWith("lib/apt/methods/")) {
            return true;
        }
        if (file.length() < 2) {
            return false;
        }
        byte[] header = new byte[4];
        try (FileInputStream fis = new FileInputStream(file)) {
            int n = fis.read(header);
            if (n >= 2 && header[0] == '#' && header[1] == '!') {
                return true;
            }
            if (n >= 4 && header[0] == 0x7f && header[1] == 'E' && header[2] == 'L' && header[3] == 'F') {
                return true;
            }
        } catch (IOException ignored) {
            return false;
        }
        return false;
    }

    private static void installRelocationHooksAndWrapper(Context ctx, File usrDir, File homeDir) throws Exception {
        File tmpDir = new File(usrDir, "tmp");
        if (!tmpDir.exists()) //noinspection ResultOfMethodCallIgnored
            tmpDir.mkdirs();
        try {
            Os.chmod(tmpDir.getAbsolutePath(), 0755);
        } catch (Throwable ignored) {}

        String apkPath = ctx.getPackageCodePath();

        // 1. apt DPkg::Pre-Install-Pkgs hook script
        File libexecDir = new File(usrDir, "libexec");
        if (!libexecDir.exists()) //noinspection ResultOfMethodCallIgnored
            libexecDir.mkdirs();
        File aptHook = new File(libexecDir, "handsmobile-apt-hook");
        String aptHookScript =
            "#!" + PREFIX_PATH + "/bin/sh\n"
                + "set -eu\n"
                + "PREFIX=\"" + PREFIX_PATH + "\"\n"
                + "DEBS_FILE=\"${TMPDIR:-$PREFIX/tmp}/handsmobile-apt-debs-$$.txt\"\n"
                + "RESP_FILE=\"${TMPDIR:-$PREFIX/tmp}/handsmobile-reloc-resp-$$.txt\"\n"
                + "trap 'rm -f \"$DEBS_FILE\" \"$RESP_FILE\"' EXIT\n"
                + ": > \"$DEBS_FILE\"\n"
                + "while IFS= read -r line || [ -n \"$line\" ]; do\n"
                + "  case \"$line\" in\n"
                + "    *.deb)\n"
                + "      if [ -f \"$line\" ]; then\n"
                + "        printf '%s\\n' \"$line\" >> \"$DEBS_FILE\"\n"
                + "      fi\n"
                + "      ;;\n"
                + "  esac\n"
                + "done\n"
                + "if [ ! -s \"$DEBS_FILE\" ]; then\n"
                + "  exit 0\n"
                + "fi\n"
                + "if [ -n \"${HANDSMOBILE_RELOC_URL:-}\" ] && [ -n \"${HANDSMOBILE_RELOC_TOKEN:-}\" ] && [ -x \"$PREFIX/bin/curl\" ]; then\n"
                + "  HTTP_CODE=$(\"$PREFIX/bin/curl\" -sS --noproxy '*' \\\n"
                + "    -o \"$RESP_FILE\" -w \"%{http_code}\" \\\n"
                + "    -H \"Authorization: Bearer $HANDSMOBILE_RELOC_TOKEN\" \\\n"
                + "    -H \"Content-Type: text/plain; charset=utf-8\" \\\n"
                + "    -H \"Expect:\" \\\n"
                + "    --data-binary @\"$DEBS_FILE\" \\\n"
                + "    \"$HANDSMOBILE_RELOC_URL\")\n"
                + "  if [ \"$HTTP_CODE\" -lt 200 ] || [ \"$HTTP_CODE\" -ge 300 ]; then\n"
                + "    echo \"HandsMobile relocator HTTP $HTTP_CODE:\" >&2\n"
                + "    cat \"$RESP_FILE\" >&2 || true\n"
                + "    exit 1\n"
                + "  fi\n"
                + "  exit 0\n"
                + "fi\n"
                + "APK_PATH=\"${HANDSMOBILE_APK:-" + apkPath + "}\"\n"
                + "if [ ! -f \"$APK_PATH\" ]; then\n"
                + "  APK_PATH=$(pm path " + TermuxRelocation.APP_PKG + " 2>/dev/null | head -n1 | sed 's/^package://')\n"
                + "fi\n"
                + "if [ -z \"$APK_PATH\" ] || [ ! -f \"$APK_PATH\" ]; then\n"
                + "  echo \"HandsMobile relocator: APK not found\" >&2\n"
                + "  exit 1\n"
                + "fi\n"
                + "unset LD_LIBRARY_PATH || true\n"
                + "export ANDROID_DATA=\"${TMPDIR:-$PREFIX/tmp}/android-data\"\n"
                + "mkdir -p \"$ANDROID_DATA/dalvik-cache\"\n"
                + "CLASSPATH=\"$APK_PATH\" exec /system/bin/app_process / ai.handsmb.RelocateCli --deb-list \"$DEBS_FILE\"\n";
        writeExecutableFile(aptHook, aptHookScript);

        File aptConfDir = new File(usrDir, "etc/apt/apt.conf.d");
        if (!aptConfDir.exists()) //noinspection ResultOfMethodCallIgnored
            aptConfDir.mkdirs();
        File aptConf = new File(aptConfDir, "99handsmobile-relocate");
        String aptConfText =
            "DPkg::Pre-Install-Pkgs { \"" + PREFIX_PATH + "/libexec/handsmobile-apt-hook\"; };\n"
                + "DPkg::Tools::Options::" + PREFIX_PATH + "/libexec/handsmobile-apt-hook::Version \"1\";\n";
        writeTextFile(aptConf, aptConfText);

        // 2. dpkg wrapper + dpkg-divert so direct `dpkg -i` also relocates .deb files safely
        File dpkgBin = new File(usrDir, "bin/dpkg");
        File dpkgDistrib = new File(usrDir, "bin/dpkg.distrib");
        if (dpkgBin.exists() && !dpkgDistrib.exists()) {
            if (!dpkgBin.renameTo(dpkgDistrib)) {
                throw new IOException("Could not move dpkg to dpkg.distrib");
            }
            try {
                Os.chmod(dpkgDistrib.getAbsolutePath(), 0755);
            } catch (Throwable ignored) {}
        }

        if (dpkgDistrib.exists()) {
            String dpkgWrapper =
                "#!" + PREFIX_PATH + "/bin/sh\n"
                    + "PREFIX=\"" + PREFIX_PATH + "\"\n"
                    + "DEBS_FILE=\"${TMPDIR:-$PREFIX/tmp}/handsmobile-dpkg-debs-$$.txt\"\n"
                    + "RESP_FILE=\"${TMPDIR:-$PREFIX/tmp}/handsmobile-dpkg-resp-$$.txt\"\n"
                    + ": > \"$DEBS_FILE\"\n"
                    + "for arg in \"$@\"; do\n"
                    + "  case \"$arg\" in\n"
                    + "    *.deb)\n"
                    + "      if [ -f \"$arg\" ]; then\n"
                    + "        printf '%s\\n' \"$arg\" >> \"$DEBS_FILE\"\n"
                    + "      fi\n"
                    + "      ;;\n"
                    + "  esac\n"
                    + "done\n"
                    + "if [ -s \"$DEBS_FILE\" ]; then\n"
                    + "  if [ -n \"${HANDSMOBILE_RELOC_URL:-}\" ] && [ -n \"${HANDSMOBILE_RELOC_TOKEN:-}\" ] && [ -x \"$PREFIX/bin/curl\" ]; then\n"
                    + "    HTTP_CODE=$(\"$PREFIX/bin/curl\" -sS --noproxy '*' \\\n"
                    + "      -o \"$RESP_FILE\" -w \"%{http_code}\" \\\n"
                    + "      -H \"Authorization: Bearer $HANDSMOBILE_RELOC_TOKEN\" \\\n"
                    + "      -H \"Content-Type: text/plain; charset=utf-8\" \\\n"
                    + "      -H \"Expect:\" \\\n"
                    + "      --data-binary @\"$DEBS_FILE\" \\\n"
                    + "      \"$HANDSMOBILE_RELOC_URL\") || { rm -f \"$DEBS_FILE\" \"$RESP_FILE\"; exit 1; }\n"
                    + "    if [ \"$HTTP_CODE\" -lt 200 ] || [ \"$HTTP_CODE\" -ge 300 ]; then\n"
                    + "      echo \"HandsMobile relocator HTTP $HTTP_CODE:\" >&2\n"
                    + "      cat \"$RESP_FILE\" >&2 || true\n"
                    + "      rm -f \"$DEBS_FILE\" \"$RESP_FILE\"\n"
                    + "      exit 1\n"
                    + "    fi\n"
                    + "  else\n"
                    + "    APK_PATH=\"${HANDSMOBILE_APK:-" + apkPath + "}\"\n"
                    + "    if [ ! -f \"$APK_PATH\" ]; then\n"
                    + "      APK_PATH=$(pm path " + TermuxRelocation.APP_PKG + " 2>/dev/null | head -n1 | sed 's/^package://')\n"
                    + "    fi\n"
                    + "    if [ -n \"$APK_PATH\" ] && [ -f \"$APK_PATH\" ]; then\n"
                    + "      (\n"
                    + "        unset LD_LIBRARY_PATH || true\n"
                    + "        export ANDROID_DATA=\"${TMPDIR:-$PREFIX/tmp}/android-data\"\n"
                    + "        mkdir -p \"$ANDROID_DATA/dalvik-cache\"\n"
                    + "        CLASSPATH=\"$APK_PATH\" /system/bin/app_process / ai.handsmb.RelocateCli --deb-list \"$DEBS_FILE\"\n"
                    + "      ) || { rm -f \"$DEBS_FILE\" \"$RESP_FILE\"; exit 1; }\n"
                    + "    fi\n"
                    + "  fi\n"
                    + "fi\n"
                    + "rm -f \"$DEBS_FILE\" \"$RESP_FILE\"\n"
                    + "exec \"" + PREFIX_PATH + "/bin/dpkg.distrib\" \"$@\"\n";
            writeExecutableFile(dpkgBin, dpkgWrapper);

            // Register dpkg-divert cleanly so future apt upgrades update dpkg.distrib, not our wrapper
            runShellStreaming(
                ctx,
                "dpkg-divert --list \"" + PREFIX_PATH + "/bin/dpkg\" | grep -q dpkg.distrib "
                    + "|| dpkg-divert --local --add --divert \"" + PREFIX_PATH + "/bin/dpkg.distrib\" \"" + PREFIX_PATH + "/bin/dpkg\"",
                homeDir,
                null
            );
        }

        // 3. Profile & shell env helpers
        File profileDir = new File(usrDir, "etc/profile.d");
        if (!profileDir.exists()) //noinspection ResultOfMethodCallIgnored
            profileDir.mkdirs();
        String profileScript =
            "export PREFIX=\"" + PREFIX_PATH + "\"\n"
                + "export HOME=\"" + HOME_PATH + "\"\n"
                + "export TMPDIR=\"" + PREFIX_PATH + "/tmp\"\n"
                + "export LD_LIBRARY_PATH=\"" + PREFIX_PATH + "/lib\"\n"
                + "export PATH=\"" + PREFIX_PATH + "/bin:/system/bin:/system/xbin\"\n"
                + "export SSL_CERT_FILE=\"" + PREFIX_PATH + "/etc/tls/cert.pem\"\n"
                + "export CURL_CA_BUNDLE=\"" + PREFIX_PATH + "/etc/tls/cert.pem\"\n";
        writeTextFile(new File(profileDir, "handsmobile.sh"), profileScript);
        writeTextFile(new File(homeDir, ".bashrc"), profileScript + "cd \"" + WORKSPACE_PATH + "\" 2>/dev/null || true\n");
    }

    private static void writeTextFile(File file, String content) throws IOException {
        try (FileOutputStream fos = new FileOutputStream(file, false)) {
            fos.write(content.getBytes(StandardCharsets.UTF_8));
        }
    }

    private static void writeExecutableFile(File file, String content) throws IOException {
        writeTextFile(file, content);
        try {
            Os.chmod(file.getAbsolutePath(), 0755);
        } catch (Throwable ignored) {}
    }

    private interface LineConsumer {
        void accept(String line);
    }

    private static void runShellChecked(Context ctx, String command, File cwd, LineConsumer onLine) throws Exception {
        int code = runShellStreaming(ctx, command, cwd, onLine);
        if (code != 0) {
            throw new IOException("Command failed (exit " + code + "): " + command);
        }
    }

    private static int runShellStreaming(Context ctx, String command, File cwd, LineConsumer onLine) throws Exception {
        File bash = new File(PREFIX_PATH + "/bin/bash");
        String shellBin = bash.isFile() ? bash.getAbsolutePath() : PREFIX_PATH + "/bin/sh";
        ProcessBuilder pb = new ProcessBuilder(shellBin, "-c", command);
        pb.directory(cwd);
        pb.environment().clear();
        pb.environment().putAll(buildShellEnv(ctx));
        pb.redirectErrorStream(true);
        Process proc = pb.start();

        try (BufferedReader reader = new BufferedReader(new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (onLine != null && !line.trim().isEmpty()) {
                    onLine.accept(line);
                }
            }
        }
        return proc.waitFor();
    }

    private static void deleteRecursive(File file) {
        if (file == null || (!file.exists() && !TermuxRelocation.isSymlink(file))) {
            return;
        }
        if (!TermuxRelocation.isSymlink(file) && file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursive(child);
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }
}

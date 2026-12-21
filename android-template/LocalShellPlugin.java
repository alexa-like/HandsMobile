package ai.handsmb;

import android.content.Context;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "LocalShell")
public class LocalShellPlugin extends Plugin {
    private static final int MAX_OUTPUT_BYTES = 128 * 1024;
    private static final int MAX_READ_FILE_BYTES = 2 * 1024 * 1024;
    private static final int MAX_LIST_FILES = 300;
    private static final Set<String> IGNORED_DIRS = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList("node_modules", ".git", ".next", "dist", "build", ".cache", "__pycache__"))
    );

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final AtomicBoolean setupRunning = new AtomicBoolean(false);
    private volatile String lastSetupError = "";

    @PluginMethod
    public void getStatus(PluginCall call) {
        executor.execute(() -> {
            try {
                call.resolve(buildStatus(getContext()));
            } catch (Exception e) {
                call.reject("Could not read LocalShell status.", e);
            }
        });
    }

    @PluginMethod
    public void setupEnvironment(PluginCall call) {
        if (!setupRunning.compareAndSet(false, true)) {
            call.reject("Environment setup is already running.");
            return;
        }
        final boolean force = Boolean.TRUE.equals(call.getBoolean("force", false));
        final Context ctx = getContext();
        lastSetupError = "";

        executor.execute(() -> {
            try {
                BootstrapInstaller.install(ctx, force, (stage, progress, message, logLine) -> {
                    JSObject evt = new JSObject();
                    evt.put("stage", stage);
                    evt.put("progress", progress);
                    evt.put("message", message);
                    if (logLine != null) {
                        evt.put("logLine", logLine);
                    }
                    notifyListeners("setupProgress", evt);
                });
                call.resolve(buildStatus(ctx));
            } catch (Exception e) {
                String msg = e.getMessage() != null ? e.getMessage() : "Linux setup failed.";
                lastSetupError = msg;
                JSObject evt = new JSObject();
                evt.put("stage", "error");
                evt.put("progress", 0);
                evt.put("message", msg);
                evt.put("logLine", msg);
                notifyListeners("setupProgress", evt);
                call.reject(msg, e);
            } finally {
                setupRunning.set(false);
            }
        });
    }

    @PluginMethod
    public void exec(PluginCall call) {
        String command = call.getString("command", "");
        if (command == null || command.trim().isEmpty()) {
            call.reject("Command is required.");
            return;
        }
        String relCwd = call.getString("cwd", "");
        Integer rawTimeout = call.getInt("timeoutSec", 90);
        int timeoutSec = Math.max(5, Math.min(300, rawTimeout != null ? rawTimeout : 90));
        Context ctx = getContext();

        executor.execute(() -> {
            try {
                File bash = new File(BootstrapInstaller.PREFIX_PATH + "/bin/bash");
                if (!bash.isFile()) {
                    call.reject("Built-in Phone Linux is not installed yet. Open Settings → Phone Linux to install it.");
                    return;
                }

                File workspace = ensureWorkspaceDir(ctx);
                File cwd = (relCwd != null && !relCwd.trim().isEmpty())
                    ? resolveWorkspaceFile(workspace, relCwd.trim())
                    : workspace;
                if (!cwd.isDirectory()) {
                    cwd = workspace;
                }

                ProcessBuilder pb = new ProcessBuilder(bash.getAbsolutePath(), "-c", command);
                pb.directory(cwd);
                pb.environment().clear();
                pb.environment().putAll(BootstrapInstaller.buildShellEnv(ctx));
                Process proc = pb.start();

                ByteArrayOutputStream stdoutBuf = new ByteArrayOutputStream();
                ByteArrayOutputStream stderrBuf = new ByteArrayOutputStream();

                Thread tOut = new Thread(() -> drainStreamCapped(proc.getInputStream(), stdoutBuf, MAX_OUTPUT_BYTES));
                Thread tErr = new Thread(() -> drainStreamCapped(proc.getErrorStream(), stderrBuf, MAX_OUTPUT_BYTES));
                tOut.start();
                tErr.start();

                boolean finished = proc.waitFor(timeoutSec, TimeUnit.SECONDS);
                if (!finished) {
                    proc.destroyForcibly();
                    proc.waitFor(3, TimeUnit.SECONDS);
                }
                tOut.join(2000);
                tErr.join(2000);

                String stdout = new String(stdoutBuf.toByteArray(), StandardCharsets.UTF_8);
                String stderr = new String(stderrBuf.toByteArray(), StandardCharsets.UTF_8);
                if (!finished) {
                    stderr = (stderr.isEmpty() ? "" : stderr + "\n") + "Command timed out after " + timeoutSec + "s.";
                }

                JSObject ret = new JSObject();
                ret.put("stdout", stdout);
                ret.put("stderr", stderr);
                ret.put("exitCode", finished ? proc.exitValue() : 124);
                ret.put("timedOut", !finished);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Command execution failed.", e);
            }
        });
    }

    @PluginMethod
    public void listFiles(PluginCall call) {
        Context ctx = getContext();
        executor.execute(() -> {
            try {
                File workspace = ensureWorkspaceDir(ctx);
                List<FileEntry> entries = new ArrayList<>();
                collectFiles(workspace, "", entries);
                Collections.sort(entries, (a, b) -> a.path.compareToIgnoreCase(b.path));

                SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
                iso.setTimeZone(TimeZone.getTimeZone("UTC"));

                JSArray arr = new JSArray();
                for (FileEntry fe : entries) {
                    JSObject item = new JSObject();
                    item.put("path", fe.path);
                    item.put("size", fe.size);
                    item.put("updatedAt", iso.format(new Date(fe.lastModified)));
                    arr.put(item);
                }
                JSObject ret = new JSObject();
                ret.put("files", arr);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Could not list workspace files.", e);
            }
        });
    }

    @PluginMethod
    public void readFile(PluginCall call) {
        String relPath = call.getString("path", "");
        if (relPath == null || relPath.trim().isEmpty()) {
            call.reject("File path is required.");
            return;
        }
        Context ctx = getContext();
        executor.execute(() -> {
            try {
                File workspace = ensureWorkspaceDir(ctx);
                File target = resolveWorkspaceFile(workspace, relPath);
                if (!target.isFile()) {
                    call.reject("File not found: " + relPath);
                    return;
                }
                if (target.length() > MAX_READ_FILE_BYTES) {
                    call.reject("File exceeds 2 MB editor preview limit.");
                    return;
                }
                byte[] bytes = readAllBytes(target);
                JSObject ret = new JSObject();
                ret.put("path", normalizeRelPath(workspace, target));
                ret.put("content", new String(bytes, StandardCharsets.UTF_8));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Could not read file.", e);
            }
        });
    }

    @PluginMethod
    public void writeFile(PluginCall call) {
        String relPath = call.getString("path", "");
        String content = call.getString("content", "");
        if (relPath == null || relPath.trim().isEmpty()) {
            call.reject("File path is required.");
            return;
        }
        final String safeContent = content != null ? content : "";
        Context ctx = getContext();
        executor.execute(() -> {
            try {
                File workspace = ensureWorkspaceDir(ctx);
                File target = resolveWorkspaceFile(workspace, relPath);
                if (target.isDirectory()) {
                    call.reject("Cannot overwrite a directory: " + relPath);
                    return;
                }
                File parent = target.getParentFile();
                if (parent != null && !parent.exists() && !parent.mkdirs()) {
                    call.reject("Could not create parent directory.");
                    return;
                }
                byte[] data = safeContent.getBytes(StandardCharsets.UTF_8);
                try (FileOutputStream fos = new FileOutputStream(target, false)) {
                    fos.write(data);
                }
                JSObject ret = new JSObject();
                ret.put("path", normalizeRelPath(workspace, target));
                ret.put("bytes", data.length);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Could not write file.", e);
            }
        });
    }

    @PluginMethod
    public void deleteFile(PluginCall call) {
        String relPath = call.getString("path", "");
        if (relPath == null || relPath.trim().isEmpty()) {
            call.reject("File path is required.");
            return;
        }
        Context ctx = getContext();
        executor.execute(() -> {
            try {
                File workspace = ensureWorkspaceDir(ctx);
                File target = resolveWorkspaceFile(workspace, relPath);
                if (target.getCanonicalPath().equals(workspace.getCanonicalPath())) {
                    call.reject("Cannot delete the workspace root directory.");
                    return;
                }
                if (!target.exists() && !TermuxRelocation.isSymlink(target)) {
                    call.reject("File not found: " + relPath);
                    return;
                }
                deleteRecursive(target);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("path", relPath);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Could not delete file.", e);
            }
        });
    }

    private JSObject buildStatus(Context ctx) {
        boolean installed = BootstrapInstaller.isBootstrapped(ctx);
        String bashVer = installed ? probeTool(ctx, "bash --version | head -n1") : "";
        JSObject tools = new JSObject();
        tools.put("bash", bashVer);
        tools.put("git", installed ? probeTool(ctx, "git --version") : "");
        tools.put("node", installed ? probeTool(ctx, "node --version") : "");
        tools.put("npm", installed ? probeTool(ctx, "npm --version") : "");
        tools.put("python3", installed ? probeTool(ctx, "python3 --version") : "");

        JSObject ret = new JSObject();
        ret.put("isNative", true);
        ret.put("packageId", ctx.getPackageName());
        ret.put("targetSdk", ctx.getApplicationInfo().targetSdkVersion);
        ret.put("arch", BootstrapInstaller.resolveTermuxArch());
        ret.put("installed", installed);
        ret.put("ready", installed && !bashVer.isEmpty());
        ret.put("setupInProgress", setupRunning.get());
        ret.put("prefixDir", BootstrapInstaller.PREFIX_PATH);
        ret.put("homeDir", BootstrapInstaller.HOME_PATH);
        ret.put("workspaceDir", BootstrapInstaller.WORKSPACE_PATH);
        ret.put("tools", tools);
        ret.put("lastError", lastSetupError);
        return ret;
    }

    private String probeTool(Context ctx, String cmd) {
        try {
            File bash = new File(BootstrapInstaller.PREFIX_PATH + "/bin/bash");
            if (!bash.isFile()) return "";
            ProcessBuilder pb = new ProcessBuilder(bash.getAbsolutePath(), "-c", cmd);
            pb.environment().clear();
            pb.environment().putAll(BootstrapInstaller.buildShellEnv(ctx));
            pb.redirectErrorStream(true);
            Process proc = pb.start();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            drainStreamCapped(proc.getInputStream(), out, 1024);
            boolean done = proc.waitFor(4, TimeUnit.SECONDS);
            if (!done) {
                proc.destroyForcibly();
                return "";
            }
            if (proc.exitValue() != 0) return "";
            return new String(out.toByteArray(), StandardCharsets.UTF_8).trim();
        } catch (Throwable ignored) {
            return "";
        }
    }

    private File ensureWorkspaceDir(Context ctx) throws IOException {
        File home = new File(ctx.getFilesDir(), "home");
        File workspace = new File(home, "workspace");
        if (!workspace.exists() && !workspace.mkdirs()) {
            throw new IOException("Could not create workspace directory.");
        }
        return workspace;
    }

    private File resolveWorkspaceFile(File workspace, String relPath) throws IOException {
        String cleaned = relPath.replace('\\', '/').trim();
        while (cleaned.startsWith("/")) {
            cleaned = cleaned.substring(1);
        }
        File target = cleaned.isEmpty() ? workspace : new File(workspace, cleaned);
        String wsCanon = workspace.getCanonicalPath();
        String targetCanon = target.getCanonicalPath();
        if (!targetCanon.equals(wsCanon) && !targetCanon.startsWith(wsCanon + File.separator)) {
            throw new IOException("Access denied outside workspace: " + relPath);
        }
        return target;
    }

    private String normalizeRelPath(File workspace, File target) throws IOException {
        String wsCanon = workspace.getCanonicalPath();
        String targetCanon = target.getCanonicalPath();
        if (targetCanon.equals(wsCanon)) return "";
        String rel = targetCanon.substring(wsCanon.length() + 1);
        return rel.replace(File.separatorChar, '/');
    }

    private static final class FileEntry {
        final String path;
        final long size;
        final long lastModified;

        FileEntry(String path, long size, long lastModified) {
            this.path = path;
            this.size = size;
            this.lastModified = lastModified;
        }
    }

    private void collectFiles(File dir, String prefix, List<FileEntry> out) {
        if (out.size() >= MAX_LIST_FILES) return;
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (out.size() >= MAX_LIST_FILES) return;
            String name = child.getName();
            String rel = prefix.isEmpty() ? name : prefix + "/" + name;
            if (!TermuxRelocation.isSymlink(child) && child.isDirectory()) {
                if (!IGNORED_DIRS.contains(name)) {
                    collectFiles(child, rel, out);
                }
            } else if (child.isFile()) {
                out.add(new FileEntry(rel, child.length(), child.lastModified()));
            }
        }
    }

    private static void drainStreamCapped(InputStream in, ByteArrayOutputStream out, int maxBytes) {
        byte[] buf = new byte[8192];
        int remaining = maxBytes;
        try {
            int n;
            while ((n = in.read(buf)) != -1) {
                if (remaining > 0) {
                    int writeLen = Math.min(n, remaining);
                    out.write(buf, 0, writeLen);
                    remaining -= writeLen;
                }
            }
        } catch (IOException ignored) {
        }
    }

    private static byte[] readAllBytes(File file) throws IOException {
        try (FileInputStream fis = new FileInputStream(file);
             ByteArrayOutputStream baos = new ByteArrayOutputStream((int) Math.min(file.length(), 1024 * 1024))) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = fis.read(buf)) != -1) {
                baos.write(buf, 0, n);
            }
            return baos.toByteArray();
        }
    }

    private static void deleteRecursive(File file) {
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

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}

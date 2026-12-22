package ai.handsmb;

import android.content.Context;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "LocalShell")
public class LocalShellPlugin extends Plugin {
    private static final int MAX_OUTPUT_BYTES = 128 * 1024;
    private static final int MAX_READ_FILE_BYTES = 2 * 1024 * 1024;
    private static final int MAX_BINARY_FILE_BYTES = 8 * 1024 * 1024;
    private static final int MAX_SNAPSHOT_FILE_BYTES = 512 * 1024;
    private static final int MAX_SNAPSHOTS_PER_PROJECT = 8;
    private static final int MAX_LIST_FILES = 300;
    private static final String DEFAULT_PROJECT_ID = "starter-app";
    private static final String PROJECTS_META_FILE = "_projects.json";
    private static final String CWD_MARKER = "__HM_CWD__";

    private static final Set<String> IGNORED_DIRS = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList("node_modules", ".git", ".next", "dist", "build", ".cache", "__pycache__"))
    );

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final AtomicBoolean setupRunning = new AtomicBoolean(false);
    private final ConcurrentHashMap<String, Process> runningProcesses = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, ManagedService> managedServices = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> projectCwdMap = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Deque<ProjectSnapshot>> snapshotsByProject = new ConcurrentHashMap<>();
    private final Object metaLock = new Object();
    private volatile String lastSetupError = "";

    private static final int MAX_SERVICE_LOG_LINES = 300;

    private static final class ManagedService {
        final String name;
        final String projectId;
        final String command;
        final Process process;
        final long startedAtMs;
        final Deque<String> logs = new ArrayDeque<>();

        ManagedService(String name, String projectId, String command, Process process) {
            this.name = name;
            this.projectId = projectId;
            this.command = command;
            this.process = process;
            this.startedAtMs = System.currentTimeMillis();
        }

        void appendLog(String line) {
            synchronized (logs) {
                logs.addLast(line);
                while (logs.size() > MAX_SERVICE_LOG_LINES) {
                    logs.removeFirst();
                }
            }
        }

        List<String> tailLogs(int tail) {
            synchronized (logs) {
                List<String> all = new ArrayList<>(logs);
                int start = Math.max(0, all.size() - Math.max(1, Math.min(MAX_SERVICE_LOG_LINES, tail)));
                return all.subList(start, all.size());
            }
        }

        boolean isRunning() {
            return process.isAlive();
        }
    }

    private static final class ProjectSnapshot {
        final String id;
        final String label;
        final String createdAt;
        final Map<String, byte[]> files;

        ProjectSnapshot(String id, String label, String createdAt, Map<String, byte[]> files) {
            this.id = id;
            this.label = label;
            this.createdAt = createdAt;
            this.files = files;
        }
    }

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
    public void listProjects(PluginCall call) {
        final Context ctx = getContext();
        executor.execute(() -> {
            try {
                JSONArray list = loadProjectsMeta(ctx);
                JSArray arr = new JSArray();
                for (int i = 0; i < list.length(); i++) {
                    JSONObject item = list.optJSONObject(i);
                    if (item == null) continue;
                    JSObject obj = new JSObject();
                    obj.put("id", item.optString("id"));
                    obj.put("name", item.optString("name"));
                    obj.put("createdAt", item.optString("createdAt"));
                    obj.put("updatedAt", item.optString("updatedAt"));
                    obj.put("fileCount", countProjectFiles(ctx, item.optString("id")));
                    arr.put(obj);
                }
                JSObject ret = new JSObject();
                ret.put("projects", arr);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Could not list Phone Linux projects.", e);
            }
        });
    }

    @PluginMethod
    public void createProject(PluginCall call) {
        final String rawName = call.getString("name", "New Project");
        final Context ctx = getContext();
        executor.execute(() -> {
            try {
                String name = (rawName != null && !rawName.trim().isEmpty()) ? rawName.trim() : "New Project";
                if (name.length() > 60) name = name.substring(0, 60);
                String slug = slugify(name) + "-" + UUID.randomUUID().toString().substring(0, 4);
                String now = nowIso();

                synchronized (metaLock) {
                    JSONArray list = loadProjectsMeta(ctx);
                    File projectDir = ensureProjectDir(ctx, slug);
                    seedStarterIfEmpty(projectDir, name);

                    JSONObject meta = new JSONObject();
                    meta.put("id", slug);
                    meta.put("name", name);
                    meta.put("createdAt", now);
                    meta.put("updatedAt", now);
                    list.put(meta);
                    saveProjectsMeta(ctx, list);

                    JSObject project = new JSObject();
                    project.put("id", slug);
                    project.put("name", name);
                    project.put("createdAt", now);
                    project.put("updatedAt", now);
                    project.put("fileCount", countProjectFiles(ctx, slug));
                    JSObject ret = new JSObject();
                    ret.put("project", project);
                    call.resolve(ret);
                }
            } catch (Exception e) {
                call.reject("Could not create Phone Linux project.", e);
            }
        });
    }

    @PluginMethod
    public void renameProject(PluginCall call) {
        final String projectId = sanitizeProjectId(call.getString("projectId", ""));
        final String rawName = call.getString("name", "");
        final Context ctx = getContext();
        if (projectId == null || rawName == null || rawName.trim().isEmpty()) {
            call.reject("Project ID and name are required.");
            return;
        }
        executor.execute(() -> {
            try {
                String name = rawName.trim();
                if (name.length() > 60) name = name.substring(0, 60);
                String now = nowIso();
                synchronized (metaLock) {
                    JSONArray list = loadProjectsMeta(ctx);
                    JSONObject updated = null;
                    for (int i = 0; i < list.length(); i++) {
                        JSONObject item = list.optJSONObject(i);
                        if (item != null && projectId.equals(item.optString("id"))) {
                            item.put("name", name);
                            item.put("updatedAt", now);
                            updated = item;
                            break;
                        }
                    }
                    if (updated == null) {
                        call.reject("Project not found.");
                        return;
                    }
                    saveProjectsMeta(ctx, list);
                    JSObject project = new JSObject();
                    project.put("id", updated.optString("id"));
                    project.put("name", updated.optString("name"));
                    project.put("createdAt", updated.optString("createdAt"));
                    project.put("updatedAt", updated.optString("updatedAt"));
                    project.put("fileCount", countProjectFiles(ctx, updated.optString("id")));
                    JSObject ret = new JSObject();
                    ret.put("project", project);
                    call.resolve(ret);
                }
            } catch (Exception e) {
                call.reject("Could not rename Phone Linux project.", e);
            }
        });
    }

    @PluginMethod
    public void deleteProject(PluginCall call) {
        final String projectId = sanitizeProjectId(call.getString("projectId", ""));
        final Context ctx = getContext();
        if (projectId == null) {
            call.reject("Valid project ID is required.");
            return;
        }
        executor.execute(() -> {
            try {
                synchronized (metaLock) {
                    JSONArray list = loadProjectsMeta(ctx);
                    if (list.length() <= 1) {
                        call.reject("Cannot delete the last remaining project.");
                        return;
                    }
                    JSONArray next = new JSONArray();
                    boolean removed = false;
                    for (int i = 0; i < list.length(); i++) {
                        JSONObject item = list.optJSONObject(i);
                        if (item == null) continue;
                        if (projectId.equals(item.optString("id"))) {
                            removed = true;
                        } else {
                            next.put(item);
                        }
                    }
                    if (!removed) {
                        call.reject("Project not found.");
                        return;
                    }
                    saveProjectsMeta(ctx, next);
                    File dir = new File(ensureProjectsRoot(ctx), projectId);
                    deleteRecursive(dir);
                    projectCwdMap.remove(projectId);
                    snapshotsByProject.remove(projectId);
                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    call.resolve(ret);
                }
            } catch (Exception e) {
                call.reject("Could not delete Phone Linux project.", e);
            }
        });
    }

    @PluginMethod
    public void startPreviewServer(PluginCall call) {
        final String projectId = resolveOrDefaultProjectId(call.getString("projectId", ""));
        final Context ctx = getContext();
        executor.execute(() -> {
            try {
                File root = ensureProjectDir(ctx, projectId);
                LocalPreviewServer server = LocalPreviewServer.ensureStarted(root);
                JSObject ret = new JSObject();
                ret.put("url", server.getBaseUrl());
                ret.put("port", server.getPort());
                ret.put("projectId", projectId);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Could not start local preview server.", e);
            }
        });
    }

    @PluginMethod
    public void captureSnapshot(PluginCall call) {
        final String projectId = resolveOrDefaultProjectId(call.getString("projectId", ""));
        final String label = call.getString("label", "Before agent edit");
        final Context ctx = getContext();
        executor.execute(() -> {
            try {
                File root = ensureProjectDir(ctx, projectId);
                Map<String, byte[]> files = new HashMap<>();
                captureFilesMap(root, "", files);
                String id = "snap-" + UUID.randomUUID().toString().substring(0, 8);
                ProjectSnapshot snap = new ProjectSnapshot(
                    id,
                    label != null && !label.trim().isEmpty() ? label.trim() : "Before agent edit",
                    nowIso(),
                    files
                );
                Deque<ProjectSnapshot> stack = snapshotsByProject.computeIfAbsent(projectId, k -> new ArrayDeque<>());
                synchronized (stack) {
                    stack.addLast(snap);
                    while (stack.size() > MAX_SNAPSHOTS_PER_PROJECT) {
                        stack.removeFirst();
                    }
                }
                JSObject ret = new JSObject();
                ret.put("snapshotId", id);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Could not capture undo snapshot.", e);
            }
        });
    }

    @PluginMethod
    public void listSnapshots(PluginCall call) {
        final String projectId = resolveOrDefaultProjectId(call.getString("projectId", ""));
        Deque<ProjectSnapshot> stack = snapshotsByProject.get(projectId);
        JSArray ids = new JSArray();
        if (stack != null) {
            synchronized (stack) {
                for (ProjectSnapshot snap : stack) {
                    ids.put(snap.id);
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("snapshotIds", ids);
        call.resolve(ret);
    }

    @PluginMethod
    public void restoreSnapshot(PluginCall call) {
        final String projectId = resolveOrDefaultProjectId(call.getString("projectId", ""));
        final String snapshotId = call.getString("snapshotId", "");
        final Context ctx = getContext();
        if (snapshotId == null || snapshotId.trim().isEmpty()) {
            call.reject("Snapshot ID is required.");
            return;
        }
        executor.execute(() -> {
            try {
                Deque<ProjectSnapshot> stack = snapshotsByProject.get(projectId);
                if (stack == null) {
                    call.reject("Snapshot not found.");
                    return;
                }
                ProjectSnapshot target = null;
                synchronized (stack) {
                    for (ProjectSnapshot snap : stack) {
                        if (snapshotId.equals(snap.id)) {
                            target = snap;
                            break;
                        }
                    }
                }
                if (target == null) {
                    call.reject("Snapshot expired or not found.");
                    return;
                }
                File root = ensureProjectDir(ctx, projectId);
                clearWorkspaceFilesKeepingIgnored(root);
                for (Map.Entry<String, byte[]> entry : target.files.entrySet()) {
                    File dest = resolveWorkspaceFile(root, entry.getKey());
                    File parent = dest.getParentFile();
                    if (parent != null && !parent.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        parent.mkdirs();
                    }
                    try (FileOutputStream fos = new FileOutputStream(dest, false)) {
                        fos.write(entry.getValue());
                    }
                }
                synchronized (stack) {
                    while (!stack.isEmpty()) {
                        ProjectSnapshot popped = stack.removeLast();
                        if (snapshotId.equals(popped.id)) {
                            break;
                        }
                    }
                }
                touchProject(ctx, projectId);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("restoredFiles", target.files.size());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Could not restore undo snapshot.", e);
            }
        });
    }

    @PluginMethod
    public void cancelExec(PluginCall call) {
        final String runId = call.getString("runId", "");
        if (runId == null || runId.trim().isEmpty()) {
            call.reject("runId is required.");
            return;
        }
        Process proc = runningProcesses.remove(runId.trim());
        if (proc != null) {
            proc.destroyForcibly();
        }
        JSObject ret = new JSObject();
        ret.put("ok", proc != null);
        call.resolve(ret);
    }

    @PluginMethod
    public void startService(PluginCall call) {
        final String rawName = call.getString("name", "");
        final String command = call.getString("command", "");
        final String projectId = resolveOrDefaultProjectId(call.getString("projectId", ""));
        final String relCwd = call.getString("cwd", "");
        final String name = sanitizeProjectId(rawName);
        if (name == null || command == null || command.trim().isEmpty()) {
            call.reject("Service name (alphanumeric) and command are required.");
            return;
        }
        final Context ctx = getContext();
        executor.execute(() -> {
            try {
                File bash = new File(BootstrapInstaller.PREFIX_PATH + "/bin/bash");
                if (!bash.isFile()) {
                    call.reject("Built-in Phone Linux is not installed yet.");
                    return;
                }
                ManagedService existing = managedServices.remove(name);
                if (existing != null && existing.isRunning()) {
                    existing.process.destroyForcibly();
                }

                File workspace = ensureProjectDir(ctx, projectId);
                File cwd = (relCwd != null && !relCwd.trim().isEmpty())
                    ? resolveWorkspaceFile(workspace, relCwd.trim())
                    : workspace;
                if (!cwd.isDirectory()) cwd = workspace;

                ProcessBuilder pb = new ProcessBuilder(bash.getAbsolutePath(), "-c", command);
                pb.directory(cwd);
                pb.environment().clear();
                pb.environment().putAll(BootstrapInstaller.buildShellEnv(ctx));
                pb.redirectErrorStream(true);
                Process proc = pb.start();

                ManagedService svc = new ManagedService(name, projectId, command, proc);
                managedServices.put(name, svc);
                Thread logger = new Thread(() -> {
                    try (BufferedReader r = new BufferedReader(new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = r.readLine()) != null) {
                            svc.appendLog(line);
                        }
                    } catch (IOException ignored) {
                    }
                }, "hm-svc-" + name);
                logger.setDaemon(true);
                logger.start();

                // Give immediate startup errors a moment to surface
                Thread.sleep(250);

                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("name", name);
                ret.put("running", svc.isRunning());
                ret.put("command", command);
                ret.put("logs", new JSArray(svc.tailLogs(25)));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Could not start service.", e);
            }
        });
    }

    @PluginMethod
    public void readServiceLogs(PluginCall call) {
        final String name = sanitizeProjectId(call.getString("name", ""));
        Integer rawTail = call.getInt("tailLines", 80);
        final int tail = rawTail != null ? rawTail : 80;
        if (name == null) {
            call.reject("Service name is required.");
            return;
        }
        ManagedService svc = managedServices.get(name);
        if (svc == null) {
            call.reject("Service not found: " + name);
            return;
        }
        JSObject ret = new JSObject();
        ret.put("name", name);
        ret.put("running", svc.isRunning());
        ret.put("logs", new JSArray(svc.tailLogs(tail)));
        call.resolve(ret);
    }

    @PluginMethod
    public void stopService(PluginCall call) {
        final String name = sanitizeProjectId(call.getString("name", ""));
        if (name == null) {
            call.reject("Service name is required.");
            return;
        }
        ManagedService svc = managedServices.remove(name);
        if (svc != null && svc.isRunning()) {
            svc.process.destroyForcibly();
        }
        JSObject ret = new JSObject();
        ret.put("ok", svc != null);
        ret.put("name", name);
        call.resolve(ret);
    }

    @PluginMethod
    public void listServices(PluginCall call) {
        JSArray arr = new JSArray();
        for (ManagedService svc : managedServices.values()) {
            JSObject obj = new JSObject();
            obj.put("name", svc.name);
            obj.put("projectId", svc.projectId);
            obj.put("command", svc.command);
            obj.put("running", svc.isRunning());
            obj.put("uptimeSec", Math.max(0, (System.currentTimeMillis() - svc.startedAtMs) / 1000));
            arr.put(obj);
        }
        JSObject ret = new JSObject();
        ret.put("services", arr);
        call.resolve(ret);
    }

    @PluginMethod
    public void exec(PluginCall call) {
        final String command = call.getString("command", "");
        if (command == null || command.trim().isEmpty()) {
            call.reject("Command is required.");
            return;
        }
        final String projectId = resolveOrDefaultProjectId(call.getString("projectId", ""));
        final String relCwd = call.getString("cwd", "");
        final String runId = call.getString("runId", UUID.randomUUID().toString());
        Integer rawTimeout = call.getInt("timeoutSec", 120);
        final int timeoutSec = Math.max(5, Math.min(300, rawTimeout != null ? rawTimeout : 120));
        final Context ctx = getContext();

        executor.execute(() -> {
            Process proc = null;
            try {
                File bash = new File(BootstrapInstaller.PREFIX_PATH + "/bin/bash");
                if (!bash.isFile()) {
                    call.reject("Built-in Phone Linux is not installed yet. Open Settings → Phone Linux to install it.");
                    return;
                }

                File workspace = ensureProjectDir(ctx, projectId);
                String rememberedCwd = projectCwdMap.getOrDefault(projectId, "");
                String desiredRelCwd = (relCwd != null && !relCwd.trim().isEmpty()) ? relCwd.trim() : rememberedCwd;
                File cwd = workspace;
                if (!desiredRelCwd.isEmpty()) {
                    try {
                        File candidate = resolveWorkspaceFile(workspace, desiredRelCwd);
                        if (candidate.isDirectory()) {
                            cwd = candidate;
                        }
                    } catch (IOException ignored) {
                        cwd = workspace;
                    }
                }

                // Append a lightweight pwd marker so consecutive shell commands remember cd changes within the project
                String wrapped = command + "\n__HM_RC=$?\nprintf '\\n" + CWD_MARKER + "%s\\n' \"$PWD\"\nexit $__HM_RC";

                ProcessBuilder pb = new ProcessBuilder(bash.getAbsolutePath(), "-c", wrapped);
                pb.directory(cwd);
                pb.environment().clear();
                pb.environment().putAll(BootstrapInstaller.buildShellEnv(ctx));
                proc = pb.start();
                runningProcesses.put(runId, proc);

                final StringBuilder stdoutAccum = new StringBuilder();
                final StringBuilder stderrAccum = new StringBuilder();
                final String[] updatedPwd = new String[] { null };
                final Process activeProc = proc;

                Thread tOut = new Thread(() -> readStreamStreaming(
                    activeProc.getInputStream(),
                    "stdout",
                    runId,
                    stdoutAccum,
                    updatedPwd
                ));
                Thread tErr = new Thread(() -> readStreamStreaming(
                    activeProc.getErrorStream(),
                    "stderr",
                    runId,
                    stderrAccum,
                    null
                ));
                tOut.start();
                tErr.start();

                boolean finished = proc.waitFor(timeoutSec, TimeUnit.SECONDS);
                if (!finished) {
                    proc.destroyForcibly();
                    proc.waitFor(3, TimeUnit.SECONDS);
                }
                tOut.join(2000);
                tErr.join(2000);

                if (updatedPwd[0] != null) {
                    try {
                        File nextCwd = new File(updatedPwd[0]);
                        String wsCanon = workspace.getCanonicalPath();
                        String nextCanon = nextCwd.getCanonicalPath();
                        if (nextCanon.equals(wsCanon)) {
                            projectCwdMap.put(projectId, "");
                        } else if (nextCanon.startsWith(wsCanon + File.separator)) {
                            projectCwdMap.put(projectId, nextCanon.substring(wsCanon.length() + 1));
                        }
                    } catch (IOException ignored) {
                        // Keep previous cwd
                    }
                }

                touchProject(ctx, projectId);
                String stderr = stderrAccum.toString();
                if (!finished) {
                    stderr = (stderr.isEmpty() ? "" : stderr + "\n") + "Command timed out after " + timeoutSec + "s.";
                }

                JSObject ret = new JSObject();
                ret.put("runId", runId);
                ret.put("stdout", stdoutAccum.toString());
                ret.put("stderr", stderr);
                ret.put("exitCode", finished ? proc.exitValue() : 124);
                ret.put("timedOut", !finished);
                ret.put("cwd", projectCwdMap.getOrDefault(projectId, ""));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Command execution failed.", e);
            } finally {
                runningProcesses.remove(runId);
            }
        });
    }

    @PluginMethod
    public void listFiles(PluginCall call) {
        final String projectId = resolveOrDefaultProjectId(call.getString("projectId", ""));
        final Context ctx = getContext();
        executor.execute(() -> {
            try {
                File workspace = ensureProjectDir(ctx, projectId);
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
        final String projectId = resolveOrDefaultProjectId(call.getString("projectId", ""));
        final String relPath = call.getString("path", "");
        if (relPath == null || relPath.trim().isEmpty()) {
            call.reject("File path is required.");
            return;
        }
        final Context ctx = getContext();
        executor.execute(() -> {
            try {
                File workspace = ensureProjectDir(ctx, projectId);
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
        final String projectId = resolveOrDefaultProjectId(call.getString("projectId", ""));
        final String relPath = call.getString("path", "");
        final String content = call.getString("content", "");
        if (relPath == null || relPath.trim().isEmpty()) {
            call.reject("File path is required.");
            return;
        }
        final String safeContent = content != null ? content : "";
        final Context ctx = getContext();
        executor.execute(() -> {
            try {
                File workspace = ensureProjectDir(ctx, projectId);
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
                touchProject(ctx, projectId);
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
    public void writeBinaryFile(PluginCall call) {
        final String projectId = resolveOrDefaultProjectId(call.getString("projectId", ""));
        final String relPath = call.getString("path", "");
        final String dataBase64 = call.getString("dataBase64", "");
        if (relPath == null || relPath.trim().isEmpty() || dataBase64 == null) {
            call.reject("File path and base64 content are required.");
            return;
        }
        final Context ctx = getContext();
        executor.execute(() -> {
            try {
                byte[] data = Base64.decode(dataBase64, Base64.DEFAULT);
                if (data.length > MAX_BINARY_FILE_BYTES) {
                    call.reject("Uploaded file exceeds 8 MB limit.");
                    return;
                }
                File workspace = ensureProjectDir(ctx, projectId);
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
                try (FileOutputStream fos = new FileOutputStream(target, false)) {
                    fos.write(data);
                }
                touchProject(ctx, projectId);
                JSObject ret = new JSObject();
                ret.put("path", normalizeRelPath(workspace, target));
                ret.put("bytes", data.length);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Could not write uploaded file.", e);
            }
        });
    }

    @PluginMethod
    public void deleteFile(PluginCall call) {
        final String projectId = resolveOrDefaultProjectId(call.getString("projectId", ""));
        final String relPath = call.getString("path", "");
        if (relPath == null || relPath.trim().isEmpty()) {
            call.reject("File path is required.");
            return;
        }
        final Context ctx = getContext();
        executor.execute(() -> {
            try {
                File workspace = ensureProjectDir(ctx, projectId);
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
                touchProject(ctx, projectId);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("path", relPath);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Could not delete file.", e);
            }
        });
    }

    private void readStreamStreaming(
        InputStream in,
        String streamName,
        String runId,
        StringBuilder accum,
        String[] updatedPwd
    ) {
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (updatedPwd != null && line.startsWith(CWD_MARKER)) {
                    updatedPwd[0] = line.substring(CWD_MARKER.length()).trim();
                    continue;
                }
                if (accum.length() < MAX_OUTPUT_BYTES) {
                    if (accum.length() > 0) accum.append('\n');
                    accum.append(line);
                }
                JSObject evt = new JSObject();
                evt.put("runId", runId);
                evt.put("stream", streamName);
                evt.put("chunk", line);
                notifyListeners("execOutput", evt);
            }
        } catch (IOException ignored) {
            // Stream closed on process exit or cancel
        }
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
        ret.put("workspaceDir", ensureProjectsRoot(ctx).getAbsolutePath());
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

    private File ensureProjectsRoot(Context ctx) {
        File home = new File(ctx.getFilesDir(), "home");
        File projectsRoot = new File(home, "projects");
        if (!projectsRoot.exists()) {
            //noinspection ResultOfMethodCallIgnored
            projectsRoot.mkdirs();
        }
        // Migrate legacy single workspace folder into starter-app on first run
        File legacyWs = new File(home, "workspace");
        File starterDir = new File(projectsRoot, DEFAULT_PROJECT_ID);
        if (legacyWs.isDirectory() && !starterDir.exists()) {
            String[] legacyEntries = legacyWs.list();
            if (legacyEntries != null && legacyEntries.length > 0) {
                legacyWs.renameTo(starterDir);
            }
        }
        return projectsRoot;
    }

    private File ensureProjectDir(Context ctx, String projectId) throws IOException {
        String safeId = resolveOrDefaultProjectId(projectId);
        File root = ensureProjectsRoot(ctx);
        File dir = new File(root, safeId);
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Could not create project directory.");
        }
        return dir;
    }

    private JSONArray loadProjectsMeta(Context ctx) {
        synchronized (metaLock) {
            File root = ensureProjectsRoot(ctx);
            File metaFile = new File(root, PROJECTS_META_FILE);
            if (metaFile.isFile()) {
                try {
                    String raw = new String(readAllBytes(metaFile), StandardCharsets.UTF_8);
                    JSONArray parsed = new JSONArray(raw);
                    if (parsed.length() > 0) {
                        return parsed;
                    }
                } catch (Throwable ignored) {
                    // Recreate below
                }
            }
            JSONArray list = new JSONArray();
            try {
                File starterDir = ensureProjectDir(ctx, DEFAULT_PROJECT_ID);
                seedStarterIfEmpty(starterDir, "My First App");
                String now = nowIso();
                JSONObject starter = new JSONObject();
                starter.put("id", DEFAULT_PROJECT_ID);
                starter.put("name", "My First App");
                starter.put("createdAt", now);
                starter.put("updatedAt", now);
                list.put(starter);
                saveProjectsMeta(ctx, list);
            } catch (Throwable ignored) {
            }
            return list;
        }
    }

    private void saveProjectsMeta(Context ctx, JSONArray list) throws IOException {
        File metaFile = new File(ensureProjectsRoot(ctx), PROJECTS_META_FILE);
        try (FileOutputStream fos = new FileOutputStream(metaFile, false)) {
            fos.write(list.toString(2).getBytes(StandardCharsets.UTF_8));
        }
    }

    private void touchProject(Context ctx, String projectId) {
        try {
            synchronized (metaLock) {
                JSONArray list = loadProjectsMeta(ctx);
                for (int i = 0; i < list.length(); i++) {
                    JSONObject item = list.optJSONObject(i);
                    if (item != null && projectId.equals(item.optString("id"))) {
                        item.put("updatedAt", nowIso());
                        saveProjectsMeta(ctx, list);
                        break;
                    }
                }
            }
        } catch (Throwable ignored) {
        }
    }

    private static void seedStarterIfEmpty(File dir, String projectName) {
        String[] children = dir.list();
        if (children != null && children.length > 0) return;
        File indexHtml = new File(dir, "index.html");
        String safeTitle = projectName.replace("<", "&lt;").replace(">", "&gt;");
        String starter =
            "<!doctype html>\n<html lang=\"en\">\n<head>\n"
                + "  <meta charset=\"UTF-8\" />\n"
                + "  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />\n"
                + "  <title>" + safeTitle + "</title>\n"
                + "  <style>body{font-family:system-ui,sans-serif;margin:0;padding:24px;background:#f6f7f9;color:#0f172a;}"
                + ".card{max-width:480px;margin:24px auto;background:#fff;border:1px solid #e2e6ec;border-radius:14px;padding:20px;}"
                + "h1{margin:0 0 8px;font-size:20px;}p{margin:0;color:#475569;font-size:14px;line-height:1.5;}</style>\n"
                + "</head>\n<body>\n<div class=\"card\"><h1>" + safeTitle + "</h1>"
                + "<p>Ready in Phone Linux. Ask the agent to build your app and preview it live right here.</p></div>\n"
                + "</body>\n</html>\n";
        try (FileOutputStream fos = new FileOutputStream(indexHtml, false)) {
            fos.write(starter.getBytes(StandardCharsets.UTF_8));
        } catch (IOException ignored) {
        }
    }

    private static String sanitizeProjectId(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim().toLowerCase(Locale.US);
        if (trimmed.matches("[a-z0-9][a-z0-9_-]{0,63}")) {
            return trimmed;
        }
        return null;
    }

    private static String resolveOrDefaultProjectId(String raw) {
        String safe = sanitizeProjectId(raw);
        return safe != null ? safe : DEFAULT_PROJECT_ID;
    }

    private static String slugify(String name) {
        String base = name.toLowerCase(Locale.US).replaceAll("[^a-z0-9]+", "-").replaceAll("^-+|-+$", "");
        if (base.isEmpty()) return "project";
        return base.length() > 32 ? base.substring(0, 32) : base;
    }

    private static String nowIso() {
        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        iso.setTimeZone(TimeZone.getTimeZone("UTC"));
        return iso.format(new Date());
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

    private int countProjectFiles(Context ctx, String projectId) {
        try {
            File dir = ensureProjectDir(ctx, projectId);
            List<FileEntry> tmp = new ArrayList<>();
            collectFiles(dir, "", tmp);
            return tmp.size();
        } catch (Throwable ignored) {
            return 0;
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

    private void captureFilesMap(File dir, String prefix, Map<String, byte[]> out) {
        if (out.size() >= MAX_LIST_FILES) return;
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (out.size() >= MAX_LIST_FILES) return;
            String name = child.getName();
            String rel = prefix.isEmpty() ? name : prefix + "/" + name;
            if (!TermuxRelocation.isSymlink(child) && child.isDirectory()) {
                if (!IGNORED_DIRS.contains(name)) {
                    captureFilesMap(child, rel, out);
                }
            } else if (child.isFile() && child.length() <= MAX_SNAPSHOT_FILE_BYTES) {
                try {
                    out.put(rel, readAllBytes(child));
                } catch (IOException ignored) {
                }
            }
        }
    }

    private void clearWorkspaceFilesKeepingIgnored(File dir) {
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (!TermuxRelocation.isSymlink(child) && child.isDirectory() && IGNORED_DIRS.contains(child.getName())) {
                continue;
            }
            deleteRecursive(child);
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
        for (Process proc : runningProcesses.values()) {
            proc.destroyForcibly();
        }
        runningProcesses.clear();
        for (ManagedService svc : managedServices.values()) {
            svc.process.destroyForcibly();
        }
        managedServices.clear();
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}

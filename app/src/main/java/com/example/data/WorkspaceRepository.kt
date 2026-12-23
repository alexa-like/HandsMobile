package com.example.data

import android.content.Context
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.OutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

data class CommandExecutionResult(
    val stdout: String,
    val stderr: String,
    val exitCode: Int,
)

data class WorkspaceSearchHit(
    val path: String,
    val lineNumber: Int?,
    val preview: String,
)

class WorkspaceRepository(private val context: Context) {

    private val workspacesRoot = File(context.filesDir, "handsmobile-workspaces").apply { mkdirs() }
    private val metaFile = File(context.filesDir, "handsmobile-projects.json")
    private val chatDir = File(context.filesDir, "handsmobile-chats").apply { mkdirs() }
    private val terminalDir = File(context.filesDir, "handsmobile-terminals").apply { mkdirs() }
    private val snapshots = mutableMapOf<String, Map<String, ByteArray>>()
    private val snapshotsByProject = mutableMapOf<String, MutableList<String>>()

    private val maxFileBytes = 512 * 1024
    private val maxBinaryBytes = 5 * 1024 * 1024
    private val maxSnapshotBytes = 10 * 1024 * 1024

    private fun isoNow(): String {
        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US)
        sdf.timeZone = TimeZone.getTimeZone("UTC")
        return sdf.format(Date())
    }

    fun nowLabel(): String =
        SimpleDateFormat("h:mm a", Locale.getDefault()).format(Date())

    private fun isValidProjectId(id: String): Boolean =
        Regex("^[a-zA-Z0-9_-]{3,64}$").matches(id.trim())

    fun slugifyProjectName(name: String): String {
        val cleaned = name.trim().lowercase(Locale.US)
            .replace(Regex("[^a-z0-9]+"), "-")
            .trim('-')
        val base = cleaned.ifEmpty { "project" }.take(28)
        val suffix = UUID.randomUUID().toString().take(5)
        return "$base-$suffix"
    }

    fun getWorkspaceDir(projectId: String): File {
        require(isValidProjectId(projectId)) { "Invalid project ID." }
        val rootCanonical = workspacesRoot.canonicalFile
        val target = File(rootCanonical, projectId.trim()).canonicalFile
        require(target.path.startsWith(rootCanonical.path + File.separator)) {
            "Invalid workspace path."
        }
        return target
    }

    fun resolveSafePath(workspaceDir: File, rawPath: String): File {
        val rootCanonical = workspaceDir.canonicalFile
        val cleaned = rawPath.replace('\\', '/').trim().trimStart('/')
        require(cleaned.isNotEmpty() && !cleaned.contains('\u0000')) {
            "Provide a valid relative file path."
        }
        val target = File(rootCanonical, cleaned).canonicalFile
        require(target == rootCanonical || target.path.startsWith(rootCanonical.path + File.separator)) {
            "Access denied: path escapes the project workspace."
        }
        return target
    }

    suspend fun listProjects(): List<ProjectSummary> = withContext(Dispatchers.IO) {
        val projects = readProjectMetaList()
        if (projects.isEmpty()) {
            val defaultProject = createEmptyDefaultProject()
            return@withContext listOf(defaultProject)
        }
        projects.map { p ->
            val dir = getWorkspaceDir(p.id)
            val count = if (dir.exists()) listFilesSync(dir).size else 0
            p.copy(fileCount = count)
        }.sortedByDescending { it.updatedAt }
    }

    private fun readProjectMetaList(): MutableList<ProjectSummary> {
        if (!metaFile.exists()) return mutableListOf()
        return try {
            val arr = JSONArray(metaFile.readText(Charsets.UTF_8))
            val list = mutableListOf<ProjectSummary>()
            for (i in 0 until arr.length()) {
                val obj = arr.getJSONObject(i)
                list.add(
                    ProjectSummary(
                        id = obj.getString("id"),
                        name = obj.optString("name", "Workspace"),
                        createdAt = obj.optString("createdAt", isoNow()),
                        updatedAt = obj.optString("updatedAt", isoNow()),
                        fileCount = obj.optInt("fileCount", 0),
                    ),
                )
            }
            list
        } catch (_: Exception) {
            mutableListOf()
        }
    }

    private fun saveProjectMetaList(list: List<ProjectSummary>) {
        val arr = JSONArray()
        for (p in list) {
            arr.put(
                JSONObject().apply {
                    put("id", p.id)
                    put("name", p.name)
                    put("createdAt", p.createdAt)
                    put("updatedAt", p.updatedAt)
                    put("fileCount", p.fileCount)
                },
            )
        }
        metaFile.writeText(arr.toString(), Charsets.UTF_8)
    }

    private fun createEmptyDefaultProject(): ProjectSummary {
        val id = "workspace-default"
        getWorkspaceDir(id).apply { mkdirs() }
        val now = isoNow()
        val project = ProjectSummary(id, "Workspace", now, now, 0)
        saveProjectMetaList(listOf(project))
        return project
    }

    fun hasPreviewEntry(projectId: String): Boolean {
        if (projectId.isBlank()) return false
        return runCatching {
            val dir = getWorkspaceDir(projectId)
            File(dir, "index.html").isFile
        }.getOrDefault(false)
    }

    suspend fun createProject(name: String, preferredId: String? = null): ProjectSummary =
        withContext(Dispatchers.IO) {
            val cleanName = name.trim().ifEmpty { "New Project" }.take(60)
            val id = preferredId?.takeIf { isValidProjectId(it) } ?: slugifyProjectName(cleanName)
            val dir = getWorkspaceDir(id).apply { mkdirs() }
            val list = readProjectMetaList()
            val now = isoNow()
            val existingIdx = list.indexOfFirst { it.id == id }
            val summary = ProjectSummary(id, cleanName, now, now, listFilesSync(dir).size)
            if (existingIdx >= 0) {
                list[existingIdx] = summary.copy(createdAt = list[existingIdx].createdAt)
            } else {
                list.add(0, summary)
            }
            saveProjectMetaList(list)
            summary
        }

    suspend fun renameProject(projectId: String, newName: String): ProjectSummary =
        withContext(Dispatchers.IO) {
            val clean = newName.trim().ifEmpty { throw IllegalArgumentException("Name cannot be empty.") }.take(60)
            val list = readProjectMetaList()
            val idx = list.indexOfFirst { it.id == projectId }
            require(idx >= 0) { "Project not found." }
            val updated = list[idx].copy(name = clean, updatedAt = isoNow())
            list[idx] = updated
            saveProjectMetaList(list)
            updated
        }

    suspend fun deleteProject(projectId: String) = withContext(Dispatchers.IO) {
        val dir = getWorkspaceDir(projectId)
        if (dir.exists()) dir.deleteRecursively()
        File(chatDir, "$projectId.json").delete()
        File(terminalDir, "$projectId.json").delete()
        snapshotsByProject.remove(projectId)?.forEach { snapshots.remove(it) }
        val list = readProjectMetaList().filterNot { it.id == projectId }
        saveProjectMetaList(list)
    }

    private fun listFilesSync(workspaceDir: File): List<WorkspaceFileEntry> {
        if (!workspaceDir.exists()) return emptyList()
        val out = mutableListOf<WorkspaceFileEntry>()
        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        workspaceDir.walkTopDown()
            .onEnter { it.name != "node_modules" && it.name != ".git" }
            .filter { it.isFile }
            .forEach { file ->
                val rel = file.relativeTo(workspaceDir).path.replace('\\', '/')
                out.add(
                    WorkspaceFileEntry(
                        path = rel,
                        size = file.length(),
                        updatedAt = sdf.format(Date(file.lastModified())),
                    ),
                )
            }
        return out.sortedBy { it.path.lowercase(Locale.US) }
    }

    suspend fun listFiles(projectId: String): List<WorkspaceFileEntry> = withContext(Dispatchers.IO) {
        listFilesSync(getWorkspaceDir(projectId))
    }

    private fun writeTextSync(workspaceDir: File, relPath: String, content: String): String {
        val target = resolveSafePath(workspaceDir, relPath)
        val bytes = content.toByteArray(Charsets.UTF_8)
        require(bytes.size <= maxFileBytes) { "File exceeds the 512 KB limit." }
        target.parentFile?.mkdirs()
        target.writeBytes(bytes)
        return target.relativeTo(workspaceDir).path.replace('\\', '/')
    }

    suspend fun readFile(projectId: String, relPath: String): String = withContext(Dispatchers.IO) {
        val dir = getWorkspaceDir(projectId)
        val target = resolveSafePath(dir, relPath)
        require(target.exists() && target.isFile) { "File not found: $relPath" }
        require(target.length() <= maxFileBytes) { "File is too large to read (${target.length()} bytes)." }
        target.readText(Charsets.UTF_8)
    }

    suspend fun readFileWithLineNumbers(
        projectId: String,
        relPath: String,
        startLine: Int? = null,
        endLine: Int? = null,
        maxChars: Int = 48_000,
    ): String = withContext(Dispatchers.IO) {
        val text = readFile(projectId, relPath)
        val lines = text.lines()
        val total = lines.size
        val start = (startLine ?: 1).coerceIn(1, total.coerceAtLeast(1))
        val end = (endLine ?: total).coerceIn(start, total.coerceAtLeast(start))
        val sb = StringBuilder()
        sb.append("File: $relPath (lines $start-$end of $total)\n")
        for (lineNo in start..end) {
            val lineText = lines[lineNo - 1]
            val entry = "$lineNo | $lineText\n"
            if (sb.length + entry.length > maxChars) {
                sb.append("...[truncated at line $lineNo of $total]")
                break
            }
            sb.append(entry)
        }
        sb.toString().trimEnd()
    }

    suspend fun readFileBytes(projectId: String, relPath: String): ByteArray? = withContext(Dispatchers.IO) {
        val dir = getWorkspaceDir(projectId)
        val target = runCatching { resolveSafePath(dir, relPath) }.getOrNull() ?: return@withContext null
        if (!target.exists() || !target.isFile) return@withContext null
        target.readBytes()
    }

    suspend fun writeFile(projectId: String, relPath: String, content: String): String =
        withContext(Dispatchers.IO) {
            val dir = getWorkspaceDir(projectId)
            val saved = writeTextSync(dir, relPath, content)
            touchProjectUpdatedAt(projectId, dir)
            saved
        }

    suspend fun writeBinaryFile(projectId: String, relPath: String, data: ByteArray): String =
        withContext(Dispatchers.IO) {
            require(data.size <= maxBinaryBytes) { "Uploaded file exceeds 5 MB limit." }
            val dir = getWorkspaceDir(projectId)
            val target = resolveSafePath(dir, relPath)
            target.parentFile?.mkdirs()
            target.writeBytes(data)
            touchProjectUpdatedAt(projectId, dir)
            target.relativeTo(dir).path.replace('\\', '/')
        }

    suspend fun editFile(
        projectId: String,
        relPath: String,
        targetSnippet: String,
        replacement: String,
    ): String = withContext(Dispatchers.IO) {
        val existing = readFile(projectId, relPath)
        require(targetSnippet.isNotEmpty()) { "Target text cannot be empty." }
        val idx = existing.indexOf(targetSnippet)
        require(idx >= 0) {
            "Target snippet not found in $relPath. Read the file first and match exact text."
        }
        val updated = existing.substring(0, idx) + replacement + existing.substring(idx + targetSnippet.length)
        writeFile(projectId, relPath, updated)
    }

    suspend fun deleteFile(projectId: String, relPath: String) = withContext(Dispatchers.IO) {
        val dir = getWorkspaceDir(projectId)
        val target = resolveSafePath(dir, relPath)
        require(target.exists()) { "File not found: $relPath" }
        if (target.isDirectory) target.deleteRecursively() else target.delete()
        touchProjectUpdatedAt(projectId, dir)
    }

    suspend fun moveFile(projectId: String, fromPath: String, toPath: String): Pair<String, String> =
        withContext(Dispatchers.IO) {
            val dir = getWorkspaceDir(projectId)
            val src = resolveSafePath(dir, fromPath)
            val dst = resolveSafePath(dir, toPath)
            require(src.exists()) { "Source path not found: $fromPath" }
            dst.parentFile?.mkdirs()
            if (!src.renameTo(dst)) {
                src.copyTo(dst, overwrite = true)
                src.delete()
            }
            touchProjectUpdatedAt(projectId, dir)
            src.relativeTo(dir).path.replace('\\', '/') to dst.relativeTo(dir).path.replace('\\', '/')
        }

    private fun touchProjectUpdatedAt(projectId: String, dir: File) {
        val list = readProjectMetaList()
        val idx = list.indexOfFirst { it.id == projectId }
        if (idx >= 0) {
            list[idx] = list[idx].copy(
                updatedAt = isoNow(),
                fileCount = listFilesSync(dir).size,
            )
            saveProjectMetaList(list)
        }
    }

    suspend fun readAllTextFilesForSync(projectId: String): List<CloudSyncHelpers.SyncableFile> =
        withContext(Dispatchers.IO) {
            val dir = getWorkspaceDir(projectId)
            listFilesSync(dir)
                .filter { CloudSyncHelpers.shouldSyncFile(it.path, it.size.toInt()) }
                .mapNotNull { entry ->
                    runCatching {
                        val content = resolveSafePath(dir, entry.path).readText(Charsets.UTF_8)
                        CloudSyncHelpers.SyncableFile(entry.path, content)
                    }.getOrNull()
                }
        }

    suspend fun captureSnapshot(projectId: String): String = withContext(Dispatchers.IO) {
        val dir = getWorkspaceDir(projectId)
        val snapId = "snap-${UUID.randomUUID().toString().take(8)}"
        val data = mutableMapOf<String, ByteArray>()
        var total = 0
        for (entry in listFilesSync(dir)) {
            if (total + entry.size > maxSnapshotBytes) break
            val file = resolveSafePath(dir, entry.path)
            if (file.exists() && file.isFile) {
                val bytes = file.readBytes()
                data[entry.path] = bytes
                total += bytes.size
            }
        }
        snapshots[snapId] = data
        val ids = snapshotsByProject.getOrPut(projectId) { mutableListOf() }
        ids.add(snapId)
        while (ids.size > 10) {
            val old = ids.removeAt(0)
            snapshots.remove(old)
        }
        snapId
    }

    fun getAvailableSnapshotIds(projectId: String): Set<String> =
        snapshotsByProject[projectId]?.toSet().orEmpty()

    suspend fun restoreSnapshot(projectId: String, snapshotId: String): Pair<Int, Int> =
        withContext(Dispatchers.IO) {
            val snap = snapshots[snapshotId] ?: throw IllegalStateException("Snapshot not available.")
            val dir = getWorkspaceDir(projectId)
            val current = listFilesSync(dir)
            var removed = 0
            for (entry in current) {
                if (entry.path !in snap) {
                    resolveSafePath(dir, entry.path).delete()
                    removed += 1
                }
            }
            var restored = 0
            for ((rel, bytes) in snap) {
                val target = resolveSafePath(dir, rel)
                target.parentFile?.mkdirs()
                target.writeBytes(bytes)
                restored += 1
            }
            touchProjectUpdatedAt(projectId, dir)
            restored to removed
        }

    suspend fun exportProjectZip(projectId: String, uri: Uri): Int = withContext(Dispatchers.IO) {
        val dir = getWorkspaceDir(projectId)
        val files = listFilesSync(dir)
        val out: OutputStream = context.contentResolver.openOutputStream(uri)
            ?: throw IllegalStateException("Unable to open destination file.")
        out.use { stream ->
            ZipOutputStream(stream).use { zos ->
                for (entry in files) {
                    val file = resolveSafePath(dir, entry.path)
                    zos.putNextEntry(ZipEntry(entry.path))
                    zos.write(file.readBytes())
                    zos.closeEntry()
                }
            }
        }
        files.size
    }

    fun injectErrorBridge(html: String): String {
        val bridge = """<script data-handsmobile-bridge>(function(){
function send(m,s,l,c){try{if(window.HandsMobileBridge&&window.HandsMobileBridge.onError){window.HandsMobileBridge.onError(String(m||'Unknown error').slice(0,1200),s?String(s).slice(0,300):'',typeof l==='number'?l:0,typeof c==='number'?c:0);}}catch(_){}}
window.addEventListener('error',function(e){if(e&&e.message){send(e.message,e.filename,e.lineno,e.colno);}else if(e&&e.target&&e.target!==window){send('Failed to load resource: '+(e.target.src||e.target.href||e.target.tagName),'',0,0);}},true);
window.addEventListener('unhandledrejection',function(e){var r=e&&e.reason;var msg=r&&r.message?r.message:String(r||'Unhandled promise rejection');send('Unhandled Promise Rejection: '+msg,'',0,0);});
var orig=console.error;console.error=function(){try{var p=[];for(var i=0;i<arguments.length;i++){var a=arguments[i];p.push(a&&a.message?a.message:(typeof a==='object'?JSON.stringify(a):String(a)));}send('console.error: '+p.join(' '),'',0,0);}catch(_){}return orig.apply(console,arguments);};
})();</script>"""
        val headRegex = Regex("<head[^>]*>", RegexOption.IGNORE_CASE)
        val match = headRegex.find(html)
        return if (match != null) {
            html.substring(0, match.range.last + 1) + bridge + html.substring(match.range.last + 1)
        } else {
            "$bridge$html"
        }
    }

    fun mimeTypeFor(path: String): String = when (path.substringAfterLast('.', "").lowercase(Locale.US)) {
        "html", "htm" -> "text/html"
        "css" -> "text/css"
        "js", "mjs" -> "application/javascript"
        "json" -> "application/json"
        "svg" -> "image/svg+xml"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "gif" -> "image/gif"
        "webp" -> "image/webp"
        "ico" -> "image/x-icon"
        "txt", "md" -> "text/plain"
        else -> "application/octet-stream"
    }

    fun isRiskyCommand(rawCommand: String): String? {
        val trimmed = rawCommand.trim().lowercase(Locale.US)
        if (trimmed.startsWith("rm ")) return "Deletes files inside your project workspace."
        if (trimmed.startsWith("mv ")) return "Moves or overwrites files inside your workspace."
        return null
    }

    /**
     * Built-in sandboxed command interpreter covering safe workspace commands without
     * spawning arbitrary shell executables.
     */
    suspend fun runSafeCommand(projectId: String, rawCommand: String): CommandExecutionResult =
        withContext(Dispatchers.IO) {
            val trimmed = rawCommand.trim()
            if (trimmed.isEmpty()) {
                return@withContext CommandExecutionResult("", "Enter a command to run.", 1)
            }
            if (trimmed.length > 500) {
                return@withContext CommandExecutionResult("", "Command is too long.", 1)
            }
            if (Regex("[;&|`$<>\\n\\r]").containsMatchIn(trimmed)) {
                return@withContext CommandExecutionResult(
                    "",
                    "Chaining, pipes, redirects, and shell substitutions are blocked in the sandbox. Run one command at a time.",
                    1,
                )
            }
            val tokens = tokenize(trimmed)
                ?: return@withContext CommandExecutionResult("", "Unclosed quote in command.", 1)
            if (tokens.isEmpty()) {
                return@withContext CommandExecutionResult("", "Enter a command to run.", 1)
            }

            val bin = tokens[0]
            val args = tokens.drop(1)
            for (arg in args) {
                if (arg.startsWith("-")) continue
                if (arg.startsWith("/") || arg.startsWith("~") || arg.split('/', '\\').contains("..")) {
                    return@withContext CommandExecutionResult(
                        "",
                        "Path argument \"$arg\" must stay inside the project workspace.",
                        1,
                    )
                }
            }

            val dir = getWorkspaceDir(projectId)
            try {
                when (bin) {
                    "help" -> CommandExecutionResult(
                        "Available sandbox commands:\nls, cat <file>, head <file>, tail <file>, wc <file>, grep <term> [file], find, pwd, echo <text>, touch <file>, mkdir <dir>, rm <file>, cp <src> <dst>, mv <src> <dst>, node --check <file>, help",
                        "",
                        0,
                    )
                    "pwd" -> CommandExecutionResult("/workspace/$projectId", "", 0)
                    "echo" -> CommandExecutionResult(args.joinToString(" "), "", 0)
                    "ls" -> {
                        val sub = args.firstOrNull { !it.startsWith("-") }
                        val target = if (sub != null) resolveSafePath(dir, sub) else dir
                        if (!target.exists()) {
                            CommandExecutionResult("", "ls: cannot access '$sub': No such file or directory", 1)
                        } else if (target.isFile) {
                            CommandExecutionResult(target.name, "", 0)
                        } else {
                            val entries = target.listFiles()?.sortedBy { it.name.lowercase(Locale.US) }.orEmpty()
                            val showLong = args.any { it.contains("l") }
                            val output = entries.joinToString("\n") { f ->
                                if (showLong) {
                                    val typeChar = if (f.isDirectory) "d" else "-"
                                    "$typeChar ${f.length().toString().padStart(7)} ${f.name}${if (f.isDirectory) "/" else ""}"
                                } else {
                                    "${f.name}${if (f.isDirectory) "/" else ""}"
                                }
                            }
                            CommandExecutionResult(output, "", 0)
                        }
                    }
                    "find" -> {
                        val files = listFilesSync(dir)
                        CommandExecutionResult(files.joinToString("\n") { it.path }, "", 0)
                    }
                    "cat" -> {
                        val path = args.firstOrNull() ?: return@withContext CommandExecutionResult("", "cat: missing file operand", 1)
                        CommandExecutionResult(readFile(projectId, path), "", 0)
                    }
                    "head" -> {
                        val path = args.lastOrNull { !it.startsWith("-") }
                            ?: return@withContext CommandExecutionResult("", "head: missing file operand", 1)
                        val lines = readFile(projectId, path).lines().take(15).joinToString("\n")
                        CommandExecutionResult(lines, "", 0)
                    }
                    "tail" -> {
                        val path = args.lastOrNull { !it.startsWith("-") }
                            ?: return@withContext CommandExecutionResult("", "tail: missing file operand", 1)
                        val lines = readFile(projectId, path).lines().takeLast(15).joinToString("\n")
                        CommandExecutionResult(lines, "", 0)
                    }
                    "wc" -> {
                        val path = args.lastOrNull { !it.startsWith("-") }
                            ?: return@withContext CommandExecutionResult("", "wc: missing file operand", 1)
                        val text = readFile(projectId, path)
                        val lineCount = text.lines().size
                        val wordCount = text.split(Regex("\\s+")).count { it.isNotBlank() }
                        val byteCount = text.toByteArray(Charsets.UTF_8).size
                        CommandExecutionResult("  $lineCount  $wordCount  $byteCount $path", "", 0)
                    }
                    "grep" -> {
                        val nonFlags = args.filterNot { it.startsWith("-") }
                        if (nonFlags.isEmpty()) return@withContext CommandExecutionResult("", "grep: missing search pattern", 1)
                        val pattern = nonFlags[0]
                        val ignoreCase = args.any { it.contains("i") }
                        val targets = if (nonFlags.size > 1) listOf(nonFlags[1]) else listFilesSync(dir).map { it.path }
                        val hits = mutableListOf<String>()
                        for (t in targets) {
                            val content = runCatching { readFile(projectId, t) }.getOrNull() ?: continue
                            content.lines().forEachIndexed { idx, line ->
                                val matches = if (ignoreCase) line.contains(pattern, true) else line.contains(pattern)
                                if (matches && hits.size < 60) {
                                    hits.add("$t:${idx + 1}: ${line.take(180)}")
                                }
                            }
                        }
                        CommandExecutionResult(hits.joinToString("\n"), "", if (hits.isEmpty()) 1 else 0)
                    }
                    "touch" -> {
                        val path = args.firstOrNull() ?: return@withContext CommandExecutionResult("", "touch: missing file operand", 1)
                        val f = resolveSafePath(dir, path)
                        f.parentFile?.mkdirs()
                        if (!f.exists()) f.createNewFile()
                        touchProjectUpdatedAt(projectId, dir)
                        CommandExecutionResult("", "", 0)
                    }
                    "mkdir" -> {
                        val path = args.lastOrNull { !it.startsWith("-") }
                            ?: return@withContext CommandExecutionResult("", "mkdir: missing operand", 1)
                        val f = resolveSafePath(dir, path)
                        f.mkdirs()
                        CommandExecutionResult("", "", 0)
                    }
                    "rm" -> {
                        val path = args.lastOrNull { !it.startsWith("-") }
                            ?: return@withContext CommandExecutionResult("", "rm: missing operand", 1)
                        deleteFile(projectId, path)
                        CommandExecutionResult("removed '$path'", "", 0)
                    }
                    "cp" -> {
                        val nonFlags = args.filterNot { it.startsWith("-") }
                        if (nonFlags.size < 2) return@withContext CommandExecutionResult("", "cp: missing destination operand", 1)
                        val src = resolveSafePath(dir, nonFlags[0])
                        val dst = resolveSafePath(dir, nonFlags[1])
                        dst.parentFile?.mkdirs()
                        src.copyTo(dst, overwrite = true)
                        touchProjectUpdatedAt(projectId, dir)
                        CommandExecutionResult("", "", 0)
                    }
                    "mv" -> {
                        val nonFlags = args.filterNot { it.startsWith("-") }
                        if (nonFlags.size < 2) return@withContext CommandExecutionResult("", "mv: missing destination operand", 1)
                        val (from, to) = moveFile(projectId, nonFlags[0], nonFlags[1])
                        CommandExecutionResult("$from -> $to", "", 0)
                    }
                    "node" -> {
                        if (args.contains("-e") || args.contains("--eval") || args.contains("-p")) {
                            CommandExecutionResult("", "Inline node -e/--eval is blocked. Write a .js file and run `node --check file.js`.", 1)
                        } else if (args.firstOrNull() == "--check" && args.size >= 2) {
                            val code = readFile(projectId, args[1])
                            val checkErr = quickBalanceCheck(code)
                            if (checkErr == null) {
                                CommandExecutionResult("Syntax check passed: ${args[1]}", "", 0)
                            } else {
                                CommandExecutionResult("", "${args[1]}: $checkErr", 1)
                            }
                        } else {
                            CommandExecutionResult("", "On-device sandbox supports `node --check <file.js>`. Use Live Preview to run web apps.", 1)
                        }
                    }
                    else -> CommandExecutionResult(
                        "",
                        "Command \"$bin\" is not available in this sandbox. Try `help` for allowed commands.",
                        1,
                    )
                }
            } catch (e: Exception) {
                CommandExecutionResult("", e.message ?: "Command failed.", 1)
            }
        }

    suspend fun searchFiles(
        projectId: String,
        rawQuery: String,
        pathFilter: String? = null,
        maxResults: Int = 50,
    ): List<WorkspaceSearchHit> = withContext(Dispatchers.IO) {
        val query = rawQuery.trim()
        require(query.isNotEmpty()) { "Search query cannot be empty." }
        val dir = getWorkspaceDir(projectId)
        val filterPrefix = pathFilter?.trim()?.trimStart('/')?.takeIf { it.isNotEmpty() }?.let { raw ->
            resolveSafePath(dir, raw).relativeTo(dir).path.replace('\\', '/')
        }

        val binaryExts = setOf(
            "png", "jpg", "jpeg", "gif", "webp", "ico", "bmp", "zip",
            "pdf", "woff", "woff2", "ttf", "otf", "mp3", "mp4", "wasm",
        )
        val hits = mutableListOf<WorkspaceSearchHit>()
        val entries = listFilesSync(dir).filter { entry ->
            if (filterPrefix == null) true
            else entry.path == filterPrefix || entry.path.startsWith("$filterPrefix/")
        }

        // 1. Filename matches first
        for (entry in entries) {
            if (hits.size >= maxResults) break
            if (entry.path.contains(query, ignoreCase = true)) {
                hits.add(WorkspaceSearchHit(entry.path, null, "(file path match)"))
            }
        }

        // 2. Content matches inside text files
        for (entry in entries) {
            if (hits.size >= maxResults) break
            val ext = entry.path.substringAfterLast('.', "").lowercase(Locale.US)
            if (ext in binaryExts || entry.size > maxFileBytes) continue
            val content = runCatching { resolveSafePath(dir, entry.path).readText(Charsets.UTF_8) }.getOrNull() ?: continue
            val lines = content.lines()
            for (idx in lines.indices) {
                if (hits.size >= maxResults) break
                val line = lines[idx]
                if (line.contains(query, ignoreCase = true)) {
                    hits.add(WorkspaceSearchHit(entry.path, idx + 1, line.trim().take(200)))
                }
            }
        }
        hits
    }

    suspend fun verifyWorkspace(projectId: String): WorkspaceVerificationResult = withContext(Dispatchers.IO) {
        val dir = getWorkspaceDir(projectId)
        val files = listFilesSync(dir)
        if (files.isEmpty()) {
            return@withContext WorkspaceVerificationResult(
                passed = true,
                issues = emptyList(),
                checkedFiles = 0,
            )
        }

        val issues = mutableListOf<String>()
        val existingSet = files.map { it.path }.toSet()

        // 1. Validate index.html structure & local asset references
        if ("index.html" in existingSet) {
            val html = runCatching { resolveSafePath(dir, "index.html").readText(Charsets.UTF_8) }.getOrDefault("")
            val refRegex = Regex("""<(?:script|link)\b[^>]*(?:src|href)=["']([^"'#?]+)["']""", RegexOption.IGNORE_CASE)
            refRegex.findAll(html).forEach { m ->
                val rawRef = m.groupValues[1].trim()
                if (rawRef.isNotEmpty() &&
                    !rawRef.startsWith("http://", ignoreCase = true) &&
                    !rawRef.startsWith("https://", ignoreCase = true) &&
                    !rawRef.startsWith("//") &&
                    !rawRef.startsWith("data:", ignoreCase = true)
                ) {
                    val normalized = rawRef.removePrefix("./").trimStart('/')
                    if (normalized.isNotEmpty() && normalized !in existingSet) {
                        issues.add("index.html references missing local file: $normalized")
                    }
                }
            }
            val scriptOpens = Regex("<script\\b", RegexOption.IGNORE_CASE).findAll(html).count()
            val scriptCloses = Regex("</script>", RegexOption.IGNORE_CASE).findAll(html).count()
            if (scriptOpens > scriptCloses) {
                issues.add("index.html has an unclosed <script> tag ($scriptOpens opened vs $scriptCloses closed).")
            }
        }

        // 2. Check JavaScript & JSON files
        var checkedCount = 0
        for (entry in files) {
            val ext = entry.path.substringAfterLast('.', "").lowercase(Locale.US)
            if (entry.size > maxFileBytes) continue
            when (ext) {
                "js", "mjs" -> {
                    checkedCount += 1
                    val code = runCatching { resolveSafePath(dir, entry.path).readText(Charsets.UTF_8) }.getOrNull() ?: continue
                    val err = quickBalanceCheck(code)
                    if (err != null) {
                        issues.add("${entry.path}: $err")
                    }
                }
                "json" -> {
                    checkedCount += 1
                    val raw = runCatching { resolveSafePath(dir, entry.path).readText(Charsets.UTF_8) }.getOrNull() ?: continue
                    val trimmed = raw.trim()
                    if (trimmed.isNotEmpty()) {
                        runCatching {
                            if (trimmed.startsWith("[")) JSONArray(trimmed) else JSONObject(trimmed)
                        }.onFailure { e ->
                            issues.add("${entry.path}: Invalid JSON (${e.message?.take(100) ?: "parse error"})")
                        }
                    }
                }
                "html", "htm", "css" -> checkedCount += 1
            }
        }

        WorkspaceVerificationResult(
            passed = issues.isEmpty(),
            issues = issues,
            checkedFiles = checkedCount,
        )
    }

    private fun tokenize(input: String): List<String>? {
        val tokens = mutableListOf<String>()
        val current = StringBuilder()
        var quote: Char? = null
        for (ch in input) {
            when {
                quote != null -> if (ch == quote) quote = null else current.append(ch)
                ch == '"' || ch == '\'' -> quote = ch
                ch.isWhitespace() -> if (current.isNotEmpty()) {
                    tokens.add(current.toString())
                    current.clear()
                }
                else -> current.append(ch)
            }
        }
        if (quote != null) return null
        if (current.isNotEmpty()) tokens.add(current.toString())
        return tokens
    }

    private fun quickBalanceCheck(code: String): String? {
        var braces = 0
        var parens = 0
        var brackets = 0
        var inStr: Char? = null
        var escaped = false
        for (ch in code) {
            if (escaped) {
                escaped = false
                continue
            }
            if (inStr != null) {
                if (ch == '\\') escaped = true
                else if (ch == inStr) inStr = null
                continue
            }
            when (ch) {
                '\'', '"', '`' -> inStr = ch
                '{' -> braces++
                '}' -> braces--
                '(' -> parens++
                ')' -> parens--
                '[' -> brackets++
                ']' -> brackets--
            }
            if (braces < 0) return "Unexpected closing brace '}'"
            if (parens < 0) return "Unexpected closing parenthesis ')'"
            if (brackets < 0) return "Unexpected closing bracket ']'"
        }
        return when {
            inStr != null -> "Unclosed string literal ($inStr)"
            braces != 0 -> "Unbalanced curly braces '{}'"
            parens != 0 -> "Unbalanced parentheses '()'"
            brackets != 0 -> "Unbalanced square brackets '[]'"
            else -> null
        }
    }

    // ---- Chat & Terminal local persistence ----

    suspend fun loadChatMessages(projectId: String): List<ChatMessage> = withContext(Dispatchers.IO) {
        val file = File(chatDir, "$projectId.json")
        if (!file.exists()) return@withContext emptyList()
        return@withContext try {
            val arr = JSONArray(file.readText(Charsets.UTF_8))
            (0 until arr.length()).map { i ->
                val obj = arr.getJSONObject(i)
                val planArr = obj.optJSONArray("plan") ?: JSONArray()
                val changesArr = obj.optJSONArray("changes") ?: JSONArray()
                val stepsArr = obj.optJSONArray("toolSteps") ?: JSONArray()
                val sourcesArr = obj.optJSONArray("sources") ?: JSONArray()
                ChatMessage(
                    id = obj.getString("id"),
                    role = obj.getString("role"),
                    content = obj.optString("content", ""),
                    plan = (0 until planArr.length()).map { j ->
                        val p = planArr.getJSONObject(j)
                        AgentPlanItem(p.getString("title"), p.optString("status", "pending"))
                    },
                    changes = (0 until changesArr.length()).map { j ->
                        val c = changesArr.getJSONObject(j)
                        AgentFileChange(
                            path = c.getString("path"),
                            action = c.optString("action", "modified"),
                            added = c.optInt("added", 0),
                            removed = c.optInt("removed", 0),
                            newPath = c.optString("newPath").takeIf { it.isNotEmpty() },
                            preview = c.optString("preview").takeIf { it.isNotEmpty() },
                        )
                    },
                    toolSteps = (0 until stepsArr.length()).map { j ->
                        val s = stepsArr.getJSONObject(j)
                        AgentToolStep(
                            id = s.getString("id"),
                            name = s.getString("name"),
                            argsSummary = s.optString("argsSummary", ""),
                            argsJson = s.optString("argsJson", "{}"),
                            result = s.optString("result").takeIf { it.isNotEmpty() },
                            status = s.optString("status", "done"),
                            durationMs = if (s.has("durationMs")) s.getLong("durationMs") else null,
                        )
                    },
                    sources = (0 until sourcesArr.length()).map { j ->
                        val src = sourcesArr.getJSONObject(j)
                        WebSource(src.getString("url"), src.optString("title").takeIf { it.isNotEmpty() })
                    },
                    timestamp = obj.optString("timestamp", nowLabel()),
                    error = obj.optBoolean("error", false),
                    cancelled = obj.optBoolean("cancelled", false),
                    hitMaxRounds = obj.optBoolean("hitMaxRounds", false),
                    snapshotId = obj.optString("snapshotId").takeIf { it.isNotEmpty() },
                    snapshotUndone = obj.optBoolean("snapshotUndone", false),
                    modelUsed = obj.optString("modelUsed").takeIf { it.isNotEmpty() },
                )
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    suspend fun saveChatMessages(projectId: String, messages: List<ChatMessage>) =
        withContext(Dispatchers.IO) {
            val arr = JSONArray()
            messages.takeLast(200).forEach { msg ->
                arr.put(
                    JSONObject().apply {
                        put("id", msg.id)
                        put("role", msg.role)
                        put("content", msg.content)
                        put("timestamp", msg.timestamp)
                        put("error", msg.error)
                        put("cancelled", msg.cancelled)
                        put("hitMaxRounds", msg.hitMaxRounds)
                        msg.snapshotId?.let { put("snapshotId", it) }
                        put("snapshotUndone", msg.snapshotUndone)
                        msg.modelUsed?.let { put("modelUsed", it) }
                        put(
                            "plan",
                            JSONArray().apply {
                                msg.plan.forEach { p ->
                                    put(JSONObject().put("title", p.title).put("status", p.status))
                                }
                            },
                        )
                        put(
                            "changes",
                            JSONArray().apply {
                                msg.changes.forEach { c ->
                                    put(
                                        JSONObject().apply {
                                            put("path", c.path)
                                            put("action", c.action)
                                            put("added", c.added)
                                            put("removed", c.removed)
                                            c.newPath?.let { put("newPath", it) }
                                            c.preview?.let { put("preview", it) }
                                        },
                                    )
                                }
                            },
                        )
                        put(
                            "toolSteps",
                            JSONArray().apply {
                                msg.toolSteps.forEach { s ->
                                    put(
                                        JSONObject().apply {
                                            put("id", s.id)
                                            put("name", s.name)
                                            put("argsSummary", s.argsSummary)
                                            put("argsJson", s.argsJson)
                                            s.result?.let { put("result", it.take(4000)) }
                                            put("status", s.status)
                                            s.durationMs?.let { put("durationMs", it) }
                                        },
                                    )
                                }
                            },
                        )
                        put(
                            "sources",
                            JSONArray().apply {
                                msg.sources.forEach { src ->
                                    put(JSONObject().put("url", src.url).put("title", src.title ?: ""))
                                }
                            },
                        )
                    },
                )
            }
            File(chatDir, "$projectId.json").writeText(arr.toString(), Charsets.UTF_8)
        }

    suspend fun loadHistoryDigest(projectId: String): String = withContext(Dispatchers.IO) {
        val file = File(chatDir, "$projectId.digest.txt")
        if (!file.exists()) return@withContext ""
        runCatching { file.readText(Charsets.UTF_8) }.getOrDefault("")
    }

    suspend fun saveHistoryDigest(projectId: String, digest: String) = withContext(Dispatchers.IO) {
        val file = File(chatDir, "$projectId.digest.txt")
        if (digest.isBlank()) {
            file.delete()
        } else {
            file.writeText(digest.take(ContextCompactor.MAX_CONTEXT_CHARS), Charsets.UTF_8)
        }
    }

    suspend fun clearHistoryDigest(projectId: String) = withContext(Dispatchers.IO) {
        File(chatDir, "$projectId.digest.txt").delete()
    }

    // ---- Persistent Agent Brain Memory ----

    suspend fun loadAgentMemory(projectId: String): List<AgentMemoryEntry> = withContext(Dispatchers.IO) {
        val file = File(chatDir, "$projectId.memory.json")
        if (!file.exists()) return@withContext emptyList()
        return@withContext try {
            val arr = JSONArray(file.readText(Charsets.UTF_8))
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                val key = o.optString("key").trim()
                val note = o.optString("note").trim()
                if (key.isEmpty() || note.isEmpty()) return@mapNotNull null
                AgentMemoryEntry(
                    key = key,
                    category = o.optString("category", "decision").ifBlank { "decision" },
                    note = note,
                    updatedAt = o.optString("updatedAt", nowLabel()),
                )
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    suspend fun upsertAgentMemory(
        projectId: String,
        key: String,
        category: String,
        note: String,
    ): List<AgentMemoryEntry> = withContext(Dispatchers.IO) {
        val cleanKey = key.trim().take(80)
        val cleanNote = note.trim().take(600)
        val cleanCat = category.trim().lowercase(Locale.US).ifBlank { "decision" }
        require(cleanKey.isNotEmpty() && cleanNote.isNotEmpty()) { "Memory key and note cannot be empty." }
        val existing = loadAgentMemory(projectId).filterNot { it.key.equals(cleanKey, ignoreCase = true) }
        val updated = (existing + AgentMemoryEntry(cleanKey, cleanCat, cleanNote, isoNow())).takeLast(40)
        saveAgentMemoryList(projectId, updated)
        updated
    }

    suspend fun deleteAgentMemory(projectId: String, key: String): List<AgentMemoryEntry> = withContext(Dispatchers.IO) {
        val updated = loadAgentMemory(projectId).filterNot { it.key.equals(key.trim(), ignoreCase = true) }
        saveAgentMemoryList(projectId, updated)
        updated
    }

    suspend fun clearAgentMemory(projectId: String) = withContext(Dispatchers.IO) {
        File(chatDir, "$projectId.memory.json").delete()
    }

    private fun saveAgentMemoryList(projectId: String, items: List<AgentMemoryEntry>) {
        val arr = JSONArray()
        items.forEach { entry ->
            arr.put(
                JSONObject()
                    .put("key", entry.key)
                    .put("category", entry.category)
                    .put("note", entry.note)
                    .put("updatedAt", entry.updatedAt),
            )
        }
        File(chatDir, "$projectId.memory.json").writeText(arr.toString(), Charsets.UTF_8)
    }

    suspend fun loadTerminalEntries(projectId: String): List<TerminalEntry> =
        withContext(Dispatchers.IO) {
            val file = File(terminalDir, "$projectId.json")
            if (!file.exists()) return@withContext emptyList()
            return@withContext try {
                val arr = JSONArray(file.readText(Charsets.UTF_8))
                (0 until arr.length()).map { i ->
                    val o = arr.getJSONObject(i)
                    TerminalEntry(
                        id = o.getString("id"),
                        command = o.optString("command", ""),
                        stdout = o.optString("stdout", ""),
                        stderr = o.optString("stderr", ""),
                        exitCode = o.optInt("exitCode", 0),
                        timestamp = o.optString("timestamp", nowLabel()),
                        source = o.optString("source", "user"),
                    )
                }
            } catch (_: Exception) {
                emptyList()
            }
        }

    suspend fun saveTerminalEntries(projectId: String, entries: List<TerminalEntry>) =
        withContext(Dispatchers.IO) {
            val arr = JSONArray()
            entries.takeLast(50).forEach { e ->
                arr.put(
                    JSONObject().apply {
                        put("id", e.id)
                        put("command", e.command)
                        put("stdout", e.stdout.take(8000))
                        put("stderr", e.stderr.take(4000))
                        put("exitCode", e.exitCode)
                        put("timestamp", e.timestamp)
                        put("source", e.source)
                    },
                )
            }
            File(terminalDir, "$projectId.json").writeText(arr.toString(), Charsets.UTF_8)
        }

    suspend fun clearAllHistory() = withContext(Dispatchers.IO) {
        chatDir.listFiles()?.forEach { it.delete() }
        terminalDir.listFiles()?.forEach { it.delete() }
    }
}

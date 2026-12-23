package com.example.data

object CloudSyncHelpers {
    const val MAX_SYNC_FILE_BYTES = 200_000
    const val MAX_SYNC_FILES_PER_PROJECT = 120
    const val MAX_SYNC_MESSAGES_PER_PROJECT = 60
    const val MAX_SYNC_MESSAGE_CHARS = 16_000

    private val IGNORED_DIRS = listOf(
        "node_modules/", "dist/", "build/", "out/", ".venv/", "venv/", "__pycache__/",
        ".git/", ".next/", ".nuxt/", ".svelte-kit/", ".cache/", ".parcel-cache/",
        ".playwright-cli/", "target/", "vendor/", "coverage/",
    )

    private val BINARY_EXT_RX = Regex(
        """\.(png|jpe?g|gif|webp|ico|bmp|tiff|mp4|webm|mov|mp3|wav|ogg|pdf|zip|tar|gz|7z|wasm|pyc|pyo|so|dylib|dll|exe|bin|woff2?|ttf|eot|otf|sqlite3?|db|jar|apk)$""",
        RegexOption.IGNORE_CASE,
    )

    data class SyncableFile(val path: String, val content: String)

    data class UploadFileItem(
        val path: String,
        val content: String,
        val hash: String,
        val size: Int,
        val docId: String,
    )

    data class DeleteFileItem(val path: String, val docId: String)

    data class SyncDeltaPlan(
        val toUpload: List<UploadFileItem>,
        val toDelete: List<DeleteFileItem>,
        val skippedCount: Int,
        val uploadBytes: Int,
        val nextManifest: Map<String, String>,
    )

    fun normalizeSyncPath(rawPath: String): String =
        rawPath.replace('\\', '/')
            .removePrefix("./")
            .trimStart('/')
            .trim()

    fun shouldSyncFile(rawPath: String, sizeBytes: Int? = null): Boolean {
        val clean = normalizeSyncPath(rawPath)
        if (clean.isEmpty() || clean.length > 240) return false
        if (clean.contains("..")) return false
        if (IGNORED_DIRS.any { dir -> clean.startsWith(dir) || clean.contains("/$dir") }) {
            return false
        }
        if (BINARY_EXT_RX.containsMatchIn(clean)) return false
        if (sizeBytes != null && sizeBytes > MAX_SYNC_FILE_BYTES) return false
        return true
    }

    /**
     * Deterministic 64-bit FNV-1a hex hash matching the original web implementation.
     */
    fun hashTextContent(text: String): String {
        var h1 = 0x811c9dc5.toInt()
        var h2 = 0x01000193
        for (i in text.indices) {
            val c = text[i].code
            h1 = (h1 xor c) * 0x01000193
            h2 = (h2 xor (c + (i and 0xff))) * 0x85ebca6b.toInt()
        }
        val part1 = (h1.toLong() and 0xffffffffL).toString(16).padStart(8, '0')
        val part2 = (h2.toLong() and 0xffffffffL).toString(16).padStart(8, '0')
        return "$part1$part2"
    }

    fun filePathToDocId(rawPath: String): String = "f-${hashTextContent(normalizeSyncPath(rawPath))}"

    fun sanitizeCloudId(raw: String, fallbackPrefix: String = "item"): String {
        val cleaned = raw.replace(Regex("[^a-zA-Z0-9_-]"), "-")
            .replace(Regex("-+"), "-")
            .trim('-')
        val base = cleaned.ifEmpty { "$fallbackPrefix-${hashTextContent(raw)}" }
        return base.take(64)
    }

    fun computeUtf8Bytes(text: String): Int = text.toByteArray(Charsets.UTF_8).size

    fun computeSyncDelta(
        files: List<SyncableFile>,
        previousManifest: Map<String, String>,
    ): SyncDeltaPlan {
        val toUpload = mutableListOf<UploadFileItem>()
        val toDelete = mutableListOf<DeleteFileItem>()
        val nextManifest = mutableMapOf<String, String>()
        var skippedCount = 0
        var uploadBytes = 0

        for (file in files.take(MAX_SYNC_FILES_PER_PROJECT)) {
            val clean = normalizeSyncPath(file.path)
            val size = computeUtf8Bytes(file.content)
            if (!shouldSyncFile(clean, size) || file.content.length > MAX_SYNC_FILE_BYTES) {
                continue
            }
            val hash = hashTextContent(file.content)
            nextManifest[clean] = hash
            if (previousManifest[clean] == hash) {
                skippedCount += 1
                continue
            }
            toUpload.add(
                UploadFileItem(
                    path = clean,
                    content = file.content,
                    hash = hash,
                    size = size,
                    docId = filePathToDocId(clean),
                ),
            )
            uploadBytes += size
        }

        for (prevPath in previousManifest.keys) {
            if (prevPath !in nextManifest) {
                toDelete.add(DeleteFileItem(path = prevPath, docId = filePathToDocId(prevPath)))
            }
        }

        return SyncDeltaPlan(toUpload, toDelete, skippedCount, uploadBytes, nextManifest)
    }

    fun formatBytesCompact(bytes: Long): String = when {
        bytes < 1024L -> "$bytes B"
        bytes < 1024L * 1024L -> String.format(java.util.Locale.US, "%.1f KB", bytes / 1024.0)
        else -> String.format(java.util.Locale.US, "%.2f MB", bytes / (1024.0 * 1024.0))
    }
}

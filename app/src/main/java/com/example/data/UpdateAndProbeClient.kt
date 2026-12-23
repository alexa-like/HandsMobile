package com.example.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

class UpdateAndProbeClient {

    suspend fun checkGithubReleases(
        repo: String,
        currentVersion: String,
    ): UpdateCheckResult = withContext(Dispatchers.IO) {
        val cleanRepo = repo.trim().trim('/')
        require(Regex("^[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+$").matches(cleanRepo)) {
            "Enter a valid GitHub repository (owner/repo)."
        }
        val url = URL("https://api.github.com/repos/$cleanRepo/releases?per_page=5")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10_000
            readTimeout = 10_000
            setRequestProperty("Accept", "application/vnd.github+json")
            setRequestProperty("User-Agent", "HandsMobile-Android/1.0")
        }
        val sdf = SimpleDateFormat("MMM d, h:mm a", Locale.getDefault())
        try {
            val code = conn.responseCode
            if (code == 404) {
                return@withContext UpdateCheckResult(
                    hasUpdate = false,
                    currentVersion = currentVersion,
                    latestVersion = currentVersion,
                    releaseName = "No releases published yet",
                    releaseNotes = "",
                    htmlUrl = "https://github.com/$cleanRepo/releases",
                    checkedAt = sdf.format(Date()),
                )
            }
            if (code != 200) throw IllegalStateException("GitHub API returned HTTP $code.")
            val arr = JSONArray(conn.inputStream.bufferedReader().use { it.readText() })
            if (arr.length() == 0) {
                return@withContext UpdateCheckResult(
                    hasUpdate = false,
                    currentVersion = currentVersion,
                    latestVersion = currentVersion,
                    releaseName = "Up to date",
                    releaseNotes = "",
                    htmlUrl = "https://github.com/$cleanRepo/releases",
                    checkedAt = sdf.format(Date()),
                )
            }
            val latest = arr.getJSONObject(0)
            val tag = latest.optString("tag_name", currentVersion).removePrefix("v")
            val hasUpdate = compareSemver(tag, currentVersion) > 0
            UpdateCheckResult(
                hasUpdate = hasUpdate,
                currentVersion = currentVersion,
                latestVersion = tag,
                releaseName = latest.optString("name", "v$tag"),
                releaseNotes = latest.optString("body", "").take(600),
                htmlUrl = latest.optString("html_url", "https://github.com/$cleanRepo/releases"),
                checkedAt = sdf.format(Date()),
            )
        } finally {
            conn.disconnect()
        }
    }

    private fun compareSemver(a: String, b: String): Int {
        val pa = a.split(Regex("[^0-9]+")).filter { it.isNotEmpty() }.mapNotNull { it.toIntOrNull() }
        val pb = b.split(Regex("[^0-9]+")).filter { it.isNotEmpty() }.mapNotNull { it.toIntOrNull() }
        val len = maxOf(pa.size, pb.size)
        for (i in 0 until len) {
            val va = pa.getOrElse(i) { 0 }
            val vb = pb.getOrElse(i) { 0 }
            if (va != vb) return va.compareTo(vb)
        }
        return 0
    }

    suspend fun probeBackendStatus(rawUrl: String): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            val clean = rawUrl.trim().trimEnd('/')
            require(clean.startsWith("https://")) { "Backend URL must start with https://" }
            val conn = (URL("$clean/api/backend/status").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8_000
                readTimeout = 8_000
            }
            try {
                val code = conn.responseCode
                if (code !in 200..299) throw IllegalStateException("Backend returned HTTP $code.")
                val json = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
                val model = json.optString("primaryModel", "Active")
                "Connected ($model)"
            } finally {
                conn.disconnect()
            }
        }
    }
}

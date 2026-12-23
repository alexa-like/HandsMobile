package com.example.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.URL
import java.net.URLEncoder
import java.util.Locale

class WebSearchClient {

    private val userAgent = "HandsMobile-Android/1.0"
    private val timeoutMs = 10_000
    private val maxResponseBytes = 512 * 1024
    private val maxPageChars = 12_000

    fun isSafePublicHttpUrl(rawUrl: String): Boolean {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) return false
        return try {
            val parsed = URL(trimmed)
            val proto = parsed.protocol.lowercase(Locale.US)
            if (proto != "http" && proto != "https") return false
            if (!parsed.userInfo.isNullOrEmpty()) return false
            val host = parsed.host.lowercase(Locale.US)
            if (host.isEmpty() ||
                host == "localhost" ||
                host.endsWith(".localhost") ||
                host.endsWith(".local") ||
                host.endsWith(".internal") ||
                host == "metadata.google.internal"
            ) return false
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun isPublicAddress(host: String): Boolean = try {
        val addrs = InetAddress.getAllByName(host)
        addrs.isNotEmpty() && addrs.none {
            it.isAnyLocalAddress || it.isLoopbackAddress || it.isLinkLocalAddress ||
                it.isSiteLocalAddress || it.isMulticastAddress
        }
    } catch (_: Exception) {
        false
    }

    private fun httpGet(urlStr: String, accept: String): Pair<Int, String> {
        val url = URL(urlStr)
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = timeoutMs
            readTimeout = timeoutMs
            instanceFollowRedirects = false
            setRequestProperty("User-Agent", userAgent)
            setRequestProperty("Accept", accept)
        }
        return try {
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val body = stream?.bufferedReader(Charsets.UTF_8)?.use { reader ->
                val sb = StringBuilder()
                val buf = CharArray(4096)
                while (sb.length < maxResponseBytes) {
                    val read = reader.read(buf)
                    if (read <= 0) break
                    sb.append(buf, 0, minOf(read, maxResponseBytes - sb.length))
                }
                sb.toString()
            }.orEmpty()
            code to body
        } finally {
            conn.disconnect()
        }
    }

    suspend fun search(rawQuery: String, source: SearchSource = SearchSource.ALL): SearchResponse =
        withContext(Dispatchers.IO) {
            val query = rawQuery.trim().take(300)
            if (query.isEmpty()) {
                return@withContext SearchResponse("", emptyList(), emptyList(), listOf("Search query cannot be empty."))
            }
            val providers = mutableListOf<String>()
            val warnings = mutableListOf<String>()
            val results = mutableListOf<SearchResultItem>()
            val seen = mutableSetOf<String>()

            fun addAll(provider: String, items: List<SearchResultItem>) {
                if (items.isNotEmpty()) providers.add(provider)
                items.forEach { item ->
                    if (results.size < 12 && seen.add(item.url) && isSafePublicHttpUrl(item.url)) {
                        results.add(item)
                    }
                }
            }

            if (source == SearchSource.ALL || source == SearchSource.DOCS) {
                runCatching { searchMdn(query, if (source == SearchSource.DOCS) 8 else 4) }
                    .onSuccess { addAll("MDN", it) }
                    .onFailure { warnings.add("MDN: ${it.message ?: "unavailable"}") }
            }
            if (source == SearchSource.ALL || source == SearchSource.WEB) {
                runCatching { searchDuckDuckGo(query, if (source == SearchSource.WEB) 8 else 5) }
                    .onSuccess { addAll("DuckDuckGo", it) }
                    .onFailure { warnings.add("DuckDuckGo: ${it.message ?: "unavailable"}") }
            }
            if (source == SearchSource.STACKOVERFLOW || (source == SearchSource.ALL && results.size < 4)) {
                runCatching { searchStackOverflow(query, if (source == SearchSource.STACKOVERFLOW) 8 else 4) }
                    .onSuccess { addAll("StackOverflow", it) }
                    .onFailure { warnings.add("StackOverflow: ${it.message ?: "unavailable"}") }
            }
            if (source == SearchSource.GITHUB) {
                runCatching { searchGitHub(query, 8) }
                    .onSuccess { addAll("GitHub", it) }
                    .onFailure { warnings.add("GitHub: ${it.message ?: "unavailable"}") }
            }

            SearchResponse(query, providers, results, warnings)
        }

    private fun searchMdn(query: String, limit: Int): List<SearchResultItem> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val (code, body) = httpGet(
            "https://developer.mozilla.org/api/v1/search?q=$encoded&size=$limit",
            "application/json",
        )
        if (code != 200) throw IllegalStateException("HTTP $code")
        val docs = JSONObject(body).optJSONArray("documents") ?: return emptyList()
        return (0 until docs.length()).mapNotNull { i ->
            val d = docs.getJSONObject(i)
            val mdnUrl = d.optString("mdn_url").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val title = d.optString("title").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            SearchResultItem(
                title = title,
                url = "https://developer.mozilla.org$mdnUrl",
                snippet = d.optString("summary").replace(Regex("\\s+"), " ").trim(),
                source = "MDN",
            )
        }
    }

    private fun searchStackOverflow(query: String, limit: Int): List<SearchResultItem> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val url = "https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=$encoded&site=stackoverflow&pagesize=$limit"
        val (code, body) = httpGet(url, "application/json")
        if (code != 200) throw IllegalStateException("HTTP $code")
        val items = JSONObject(body).optJSONArray("items") ?: return emptyList()
        return (0 until items.length()).mapNotNull { i ->
            val obj = items.getJSONObject(i)
            val link = obj.optString("link").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val title = decodeHtmlEntities(obj.optString("title"))
            val tagsArr = obj.optJSONArray("tags")
            val tags = if (tagsArr != null) {
                (0 until minOf(4, tagsArr.length())).joinToString(", ") { tagsArr.getString(it) }
            } else ""
            val meta = listOfNotNull(
                if (obj.has("score")) "Score: ${obj.getInt("score")}" else null,
                if (obj.optBoolean("is_answered")) "Answered" else null,
                if (tags.isNotEmpty()) "Tags: $tags" else null,
            ).joinToString(" · ")
            SearchResultItem(title, link, meta, "StackOverflow")
        }
    }

    private fun searchGitHub(query: String, limit: Int): List<SearchResultItem> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val (code, body) = httpGet(
            "https://api.github.com/search/repositories?q=$encoded&per_page=$limit",
            "application/vnd.github+json",
        )
        if (code != 200) throw IllegalStateException("HTTP $code")
        val items = JSONObject(body).optJSONArray("items") ?: return emptyList()
        return (0 until items.length()).mapNotNull { i ->
            val obj = items.getJSONObject(i)
            val htmlUrl = obj.optString("html_url").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val name = obj.optString("full_name").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val meta = listOfNotNull(
                obj.optString("description").takeIf { it.isNotBlank() && it != "null" },
                if (obj.has("stargazers_count")) "Stars: ${obj.getInt("stargazers_count")}" else null,
                obj.optString("language").takeIf { it.isNotBlank() && it != "null" },
            ).joinToString(" · ")
            SearchResultItem(name, htmlUrl, meta, "GitHub")
        }
    }

    private fun searchDuckDuckGo(query: String, limit: Int): List<SearchResultItem> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val (code, html) = httpGet(
            "https://api.duckduckgo.com/?q=$encoded&format=json&no_html=1&skip_disambig=1",
            "application/json",
        )
        if (code != 200) throw IllegalStateException("HTTP $code")
        val json = JSONObject(html)
        val out = mutableListOf<SearchResultItem>()
        val abstractUrl = json.optString("AbstractURL")
        val abstractText = json.optString("AbstractText")
        if (abstractUrl.isNotEmpty() && abstractText.isNotEmpty()) {
            out.add(
                SearchResultItem(
                    title = json.optString("Heading").ifEmpty { query },
                    url = abstractUrl,
                    snippet = abstractText,
                    source = "DuckDuckGo",
                ),
            )
        }
        val topics = json.optJSONArray("RelatedTopics") ?: return out
        for (i in 0 until topics.length()) {
            if (out.size >= limit) break
            val item = topics.optJSONObject(i) ?: continue
            val firstUrl = item.optString("FirstURL")
            val text = item.optString("Text")
            if (firstUrl.isNotEmpty() && text.isNotEmpty()) {
                val title = text.substringBefore(" - ").take(90)
                out.add(SearchResultItem(title, firstUrl, text, "DuckDuckGo"))
            }
        }
        return out
    }

    suspend fun readPage(rawUrl: String): ReadPageData = withContext(Dispatchers.IO) {
        require(isSafePublicHttpUrl(rawUrl)) { "Only public http:// or https:// URLs are allowed." }
        var current = rawUrl.trim()
        repeat(4) {
            val parsed = URL(current)
            require(isPublicAddress(parsed.host)) { "Blocked local or private IP address." }
            val conn = (parsed.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", userAgent)
                setRequestProperty("Accept", "text/html,text/plain,application/json;q=0.9")
            }
            try {
                val code = conn.responseCode
                if (code in 300..399) {
                    val loc = conn.getHeaderField("Location") ?: throw IllegalStateException("Redirect missing location.")
                    val next = URL(parsed, loc).toString()
                    require(isSafePublicHttpUrl(next)) { "Blocked redirect target." }
                    current = next
                } else if (code in 200..299) {
                    val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }.take(maxResponseBytes)
                    val (title, text, truncated) = htmlToReadableText(body)
                    return@withContext ReadPageData(rawUrl, current, title, text, truncated)
                } else {
                    throw IllegalStateException("Page returned HTTP $code.")
                }
            } finally {
                conn.disconnect()
            }
        }
        throw IllegalStateException("Too many redirects while reading page.")
    }

    private fun htmlToReadableText(html: String): Triple<String, String, Boolean> {
        val title = Regex("<title[^>]*>([\\s\\S]*?)</title>", RegexOption.IGNORE_CASE)
            .find(html)?.groupValues?.get(1)?.let { stripTags(it) }.orEmpty()
        val stripped = html
            .replace(Regex("<!--[\\s\\S]*?-->"), " ")
            .replace(Regex("<(head|script|style|noscript|svg|iframe|nav|header|footer|aside)[^>]*>[\\s\\S]*?</\\1>", RegexOption.IGNORE_CASE), " ")
            .replace(Regex("<(br|/p|/div|/li|/h[1-6]|/tr|/section|/article|/pre|/blockquote)[^>]*>", RegexOption.IGNORE_CASE), "\n")
            .replace(Regex("<[^>]+>"), " ")
        val clean = decodeHtmlEntities(stripped)
            .replace(Regex("[ \\t\\f\\v]+"), " ")
            .replace("\r", "")
            .replace(Regex(" *\\n *"), "\n")
            .replace(Regex("\\n{3,}"), "\n\n")
            .trim()
        return if (clean.length <= maxPageChars) {
            Triple(title, clean, false)
        } else {
            Triple(title, clean.take(maxPageChars) + "\n\n...[truncated]", true)
        }
    }

    private fun stripTags(html: String): String =
        decodeHtmlEntities(html.replace(Regex("<[^>]+>"), " ")).replace(Regex("\\s+"), " ").trim()

    private fun decodeHtmlEntities(input: String): String = input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
        .replace("&#x27;", "'")
}

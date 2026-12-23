package com.example.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.Charset
import java.util.Locale

class WebSearchClient {

    private val apiUserAgent = "HandsMobile-Android/2.0"
    private val browserUserAgent =
        "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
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
            val host = parsed.host.lowercase(Locale.US).trim('[', ']')
            if (host.isEmpty() ||
                host == "localhost" ||
                host.endsWith(".localhost") ||
                host.endsWith(".local") ||
                host.endsWith(".internal") ||
                host == "metadata.google.internal" ||
                isLiteralPrivateOrLocalIp(host)
            ) return false
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun isLiteralPrivateOrLocalIp(host: String): Boolean {
        // IPv4 dotted quad literal check
        val ipv4Parts = host.split('.')
        if (ipv4Parts.size == 4 && ipv4Parts.all { part -> part.toIntOrNull()?.let { it in 0..255 } == true }) {
            val a = ipv4Parts[0].toInt()
            val b = ipv4Parts[1].toInt()
            return a == 0 ||
                a == 10 ||
                a == 127 ||
                (a == 100 && b in 64..127) ||
                (a == 169 && b == 254) ||
                (a == 172 && b in 16..31) ||
                (a == 192 && b == 168) ||
                a >= 224
        }
        // IPv6 literal check
        if (host.contains(':')) {
            val normalized = host.substringBefore('%').lowercase(Locale.US)
            if (normalized == "::" || normalized == "::1" || normalized.startsWith("fe80:") ||
                normalized.startsWith("fc") || normalized.startsWith("fd") ||
                normalized.startsWith("::ffff:127.") || normalized.startsWith("::ffff:10.") ||
                normalized.startsWith("::ffff:192.168.") || normalized.startsWith("::ffff:169.254.")
            ) {
                return true
            }
        }
        return false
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

    private fun httpGet(
        urlStr: String,
        accept: String,
        userAgent: String = apiUserAgent,
        extraHeaders: Map<String, String> = emptyMap(),
    ): Triple<Int, String, String?> {
        var current = urlStr
        repeat(3) {
            val url = URL(current)
            val conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", userAgent)
                setRequestProperty("Accept", accept)
                extraHeaders.forEach { (k, v) -> setRequestProperty(k, v) }
            }
            try {
                val code = conn.responseCode
                if (code in 300..399) {
                    val loc = conn.getHeaderField("Location") ?: return Triple(code, "", conn.contentType)
                    val next = URL(url, loc).toString()
                    require(isSafePublicHttpUrl(next)) { "Blocked redirect target." }
                    current = next
                } else {
                    val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                    val charset = extractCharset(conn.contentType)
                    val bytes = stream?.let { readBoundedBytes(it, maxResponseBytes) } ?: ByteArray(0)
                    return Triple(code, String(bytes, charset), conn.contentType)
                }
            } finally {
                conn.disconnect()
            }
        }
        throw IllegalStateException("Too many redirects.")
    }

    private fun readBoundedBytes(stream: java.io.InputStream, maxBytes: Int): ByteArray = stream.use { input ->
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (total < maxBytes) {
            val n = input.read(buf, 0, minOf(buf.size, maxBytes - total))
            if (n <= 0) break
            out.write(buf, 0, n)
            total += n
        }
        out.toByteArray()
    }

    private fun extractCharset(contentType: String?): Charset {
        if (contentType.isNullOrBlank()) return Charsets.UTF_8
        val match = Regex("charset=[\"']?([A-Za-z0-9_\\-]+)", RegexOption.IGNORE_CASE).find(contentType)
        val name = match?.groupValues?.getOrNull(1) ?: return Charsets.UTF_8
        return runCatching { Charset.forName(name) }.getOrDefault(Charsets.UTF_8)
    }

    suspend fun search(rawQuery: String, source: SearchSource = SearchSource.ALL): SearchResponse =
        withContext(Dispatchers.IO) {
            val query = rawQuery.trim().take(300)
            if (query.isEmpty()) {
                return@withContext SearchResponse("", emptyList(), emptyList(), listOf("Search query cannot be empty."))
            }

            data class ProviderSpec(
                val label: String,
                val fetcher: () -> List<SearchResultItem>,
            )

            val specs = when (source) {
                SearchSource.WEB -> listOf(
                    ProviderSpec("Web") { searchWeb(query, 10) },
                )
                SearchSource.DOCS -> listOf(
                    ProviderSpec("MDN") { searchMdn(query, 10) },
                )
                SearchSource.STACKOVERFLOW -> listOf(
                    ProviderSpec("StackOverflow") { searchStackOverflow(query, 10) },
                )
                SearchSource.GITHUB -> listOf(
                    ProviderSpec("GitHub") { searchGitHub(query, 10) },
                )
                SearchSource.ALL -> listOf(
                    ProviderSpec("Web") { searchWeb(query, 5) },
                    ProviderSpec("MDN") { searchMdn(query, 5) },
                    ProviderSpec("StackOverflow") { searchStackOverflow(query, 5) },
                    ProviderSpec("GitHub") { searchGitHub(query, 5) },
                )
            }

            val batches = coroutineScope {
                specs.map { spec ->
                    async {
                        spec.label to runCatching { spec.fetcher() }
                    }
                }.awaitAll()
            }

            val providersUsed = mutableListOf<String>()
            val warnings = mutableListOf<String>()
            val validBatches = mutableListOf<List<SearchResultItem>>()

            for ((label, outcome) in batches) {
                outcome
                    .onSuccess { items ->
                        val safe = items.filter { isSafePublicHttpUrl(it.url) }
                        if (safe.isNotEmpty()) {
                            providersUsed.add(label)
                            validBatches.add(safe)
                        }
                    }
                    .onFailure { err ->
                        warnings.add("$label: ${err.message ?: "unavailable"}")
                    }
            }

            // Interleave round-robin so every contributing provider stays visible when source == ALL
            val maxResults = if (source == SearchSource.ALL) 14 else 10
            val merged = mutableListOf<SearchResultItem>()
            val seenUrls = mutableSetOf<String>()
            val maxDepth = validBatches.maxOfOrNull { it.size } ?: 0
            for (i in 0 until maxDepth) {
                if (merged.size >= maxResults) break
                for (batch in validBatches) {
                    if (merged.size >= maxResults) break
                    val item = batch.getOrNull(i) ?: continue
                    val normKey = normalizeUrlForDedup(item.url)
                    if (seenUrls.add(normKey)) {
                        merged.add(item)
                    }
                }
            }

            SearchResponse(query, providersUsed, merged, warnings)
        }

    private fun normalizeUrlForDedup(url: String): String = try {
        val parsed = URL(url.trim())
        val path = parsed.path.trimEnd('/')
        val queryPart = parsed.query?.let { "?$it" }.orEmpty()
        "${parsed.protocol.lowercase(Locale.US)}://${parsed.host.lowercase(Locale.US)}$path$queryPart"
    } catch (_: Exception) {
        url.trim().trimEnd('/').lowercase(Locale.US)
    }

    private fun searchWeb(query: String, limit: Int): List<SearchResultItem> {
        val collected = mutableListOf<SearchResultItem>()
        val seen = mutableSetOf<String>()
        fun appendUnique(items: List<SearchResultItem>) {
            for (item in items) {
                if (collected.size >= limit) break
                if (isSafePublicHttpUrl(item.url) && seen.add(normalizeUrlForDedup(item.url))) {
                    collected.add(item)
                }
            }
        }

        // 1. Live DuckDuckGo HTML web search
        runCatching { searchDuckDuckGoHtml(query, limit) }.onSuccess(::appendUnique)

        // 2. Fallback to DuckDuckGo Lite HTML if primary returned nothing
        if (collected.size < limit) {
            runCatching { searchDuckDuckGoLite(query, limit - collected.size) }.onSuccess(::appendUnique)
        }

        // 3. Fallback to DuckDuckGo Instant Answer + Wikipedia Search API
        if (collected.isEmpty()) {
            runCatching { searchDuckDuckGoInstantAnswer(query, limit) }.onSuccess(::appendUnique)
            if (collected.size < limit) {
                runCatching { searchWikipedia(query, limit - collected.size) }.onSuccess(::appendUnique)
            }
        }

        return collected
    }

    private fun searchDuckDuckGoHtml(query: String, limit: Int): List<SearchResultItem> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val (code, html, _) = httpGet(
            urlStr = "https://html.duckduckgo.com/html/?q=$encoded",
            accept = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            userAgent = browserUserAgent,
            extraHeaders = mapOf("Accept-Language" to "en-US,en;q=0.9"),
        )
        if (code != 200) throw IllegalStateException("HTTP $code")
        if (html.contains("anomaly-modal", ignoreCase = true) || html.contains("bots use DuckDuckGo", ignoreCase = true)) {
            throw IllegalStateException("Rate limited")
        }

        val linkRegex = Regex(
            """<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)</a>""",
            RegexOption.IGNORE_CASE,
        )
        val snippetRegex = Regex(
            """<(?:a|div|span)[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)</(?:a|div|span)>""",
            RegexOption.IGNORE_CASE,
        )

        val linkMatches = linkRegex.findAll(html).toList()
        if (linkMatches.isEmpty()) return emptyList()
        val snippetMatches = snippetRegex.findAll(html).toList()

        val out = mutableListOf<SearchResultItem>()
        for (i in linkMatches.indices) {
            if (out.size >= limit) break
            val m = linkMatches[i]
            val rawHref = decodeHtmlEntities(m.groupValues[1])
            val resolvedUrl = unwrapDuckDuckGoRedirect(rawHref) ?: continue
            if (!isSafePublicHttpUrl(resolvedUrl)) continue
            val title = stripTags(m.groupValues[2])
            if (title.isBlank()) continue
            val snippet = if (i < snippetMatches.size) stripTags(snippetMatches[i].groupValues[1]) else ""
            out.add(SearchResultItem(title = title, url = resolvedUrl, snippet = snippet, source = "Web"))
        }
        return out
    }

    private fun searchDuckDuckGoLite(query: String, limit: Int): List<SearchResultItem> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val (code, html, _) = httpGet(
            urlStr = "https://lite.duckduckgo.com/lite/?q=$encoded",
            accept = "text/html,application/xhtml+xml",
            userAgent = browserUserAgent,
            extraHeaders = mapOf("Accept-Language" to "en-US,en;q=0.9"),
        )
        if (code != 200) throw IllegalStateException("HTTP $code")

        val linkRegex = Regex(
            """<a[^>]*class=['"]result-link['"][^>]*href=['"]([^'"]+)['"][^>]*>([\s\S]*?)</a>""",
            RegexOption.IGNORE_CASE,
        )
        val snippetRegex = Regex(
            """<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)</td>""",
            RegexOption.IGNORE_CASE,
        )
        val links = linkRegex.findAll(html).toList()
        val snippets = snippetRegex.findAll(html).toList()
        val out = mutableListOf<SearchResultItem>()
        for (i in links.indices) {
            if (out.size >= limit) break
            val m = links[i]
            val resolvedUrl = unwrapDuckDuckGoRedirect(decodeHtmlEntities(m.groupValues[1])) ?: continue
            if (!isSafePublicHttpUrl(resolvedUrl)) continue
            val title = stripTags(m.groupValues[2])
            if (title.isBlank()) continue
            val snippet = if (i < snippets.size) stripTags(snippets[i].groupValues[1]) else ""
            out.add(SearchResultItem(title = title, url = resolvedUrl, snippet = snippet, source = "Web"))
        }
        return out
    }

    private fun unwrapDuckDuckGoRedirect(rawHref: String): String? {
        val href = rawHref.trim()
        if (href.isEmpty()) return null
        val full = when {
            href.startsWith("//") -> "https:$href"
            href.startsWith("/") -> "https://duckduckgo.com$href"
            else -> href
        }
        if (full.contains("duckduckgo.com/l/?") || full.contains("uddg=")) {
            val uddg = Regex("[?&]uddg=([^&]+)").find(full)?.groupValues?.getOrNull(1)
            if (!uddg.isNullOrBlank()) {
                return runCatching { URLDecoder.decode(uddg, "UTF-8") }.getOrNull()
            }
        }
        return full
    }

    private fun searchDuckDuckGoInstantAnswer(query: String, limit: Int): List<SearchResultItem> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val (code, body, _) = httpGet(
            "https://api.duckduckgo.com/?q=$encoded&format=json&no_html=1&skip_disambig=1",
            "application/json",
        )
        if (code != 200) throw IllegalStateException("HTTP $code")
        val json = JSONObject(body)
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
        fun collectTopics(arr: JSONArray?) {
            if (arr == null || out.size >= limit) return
            for (i in 0 until arr.length()) {
                if (out.size >= limit) break
                val item = arr.optJSONObject(i) ?: continue
                val nested = item.optJSONArray("Topics")
                if (nested != null) {
                    collectTopics(nested)
                    continue
                }
                val firstUrl = item.optString("FirstURL")
                val text = item.optString("Text")
                if (firstUrl.isNotEmpty() && text.isNotEmpty()) {
                    val title = text.substringBefore(" - ").take(90)
                    out.add(SearchResultItem(title, firstUrl, text, "DuckDuckGo"))
                }
            }
        }
        collectTopics(json.optJSONArray("RelatedTopics"))
        return out
    }

    private fun searchWikipedia(query: String, limit: Int): List<SearchResultItem> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val (code, body, _) = httpGet(
            "https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=$encoded&srlimit=$limit&format=json&utf8=1",
            "application/json",
        )
        if (code != 200) throw IllegalStateException("HTTP $code")
        val arr = JSONObject(body).optJSONObject("query")?.optJSONArray("search") ?: return emptyList()
        return (0 until arr.length()).mapNotNull { i ->
            val obj = arr.optJSONObject(i) ?: return@mapNotNull null
            val title = obj.optString("title").takeIf { it.isNotBlank() } ?: return@mapNotNull null
            val slug = URLEncoder.encode(title.replace(' ', '_'), "UTF-8").replace("+", "%20")
            val snippet = stripTags(obj.optString("snippet"))
            SearchResultItem(
                title = title,
                url = "https://en.wikipedia.org/wiki/$slug",
                snippet = snippet,
                source = "Wikipedia",
            )
        }
    }

    private fun searchMdn(query: String, limit: Int): List<SearchResultItem> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val (code, body, _) = httpGet(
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
                title = decodeHtmlEntities(title),
                url = "https://developer.mozilla.org$mdnUrl",
                snippet = decodeHtmlEntities(d.optString("summary")).replace(Regex("\\s+"), " ").trim(),
                source = "MDN",
            )
        }
    }

    private fun searchStackOverflow(query: String, limit: Int): List<SearchResultItem> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val url = "https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=$encoded&site=stackoverflow&pagesize=$limit"
        val (code, body, _) = httpGet(url, "application/json")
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
        val (code, body, _) = httpGet(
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

    suspend fun readPage(rawUrl: String): ReadPageData = withContext(Dispatchers.IO) {
        val trimmed = rawUrl.trim()
        require(isSafePublicHttpUrl(trimmed)) { "Only public http:// or https:// URLs are allowed." }
        var current = trimmed
        repeat(4) {
            val parsed = URL(current)
            require(isPublicAddress(parsed.host)) { "Blocked local or private IP address." }
            val conn = (parsed.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", browserUserAgent)
                setRequestProperty("Accept", "text/html,text/plain,application/json,text/markdown;q=0.9,*/*;q=0.8")
                setRequestProperty("Accept-Language", "en-US,en;q=0.9")
            }
            try {
                val code = conn.responseCode
                if (code in 300..399) {
                    val loc = conn.getHeaderField("Location") ?: throw IllegalStateException("Redirect missing location.")
                    val next = URL(parsed, loc).toString()
                    require(isSafePublicHttpUrl(next)) { "Blocked redirect target." }
                    current = next
                } else if (code in 200..299) {
                    val contentType = conn.contentType?.lowercase(Locale.US).orEmpty()
                    val charset = extractCharset(conn.contentType)
                    val bytes = readBoundedBytes(conn.inputStream, maxResponseBytes)
                    val body = String(bytes, charset)
                    val isPlainOrStructured = contentType.contains("application/json") ||
                        contentType.contains("text/plain") ||
                        contentType.contains("text/markdown") ||
                        contentType.contains("application/javascript") ||
                        contentType.contains("text/css")
                    val (title, text, truncated) = if (isPlainOrStructured &&
                        !body.trimStart().startsWith("<!doctype html", ignoreCase = true) &&
                        !body.trimStart().startsWith("<html", ignoreCase = true)
                    ) {
                        val clean = body.replace("\r", "").trim()
                        if (clean.length <= maxPageChars) {
                            Triple(parsed.host, clean, false)
                        } else {
                            Triple(parsed.host, clean.take(maxPageChars) + "\n\n...[truncated]", true)
                        }
                    } else {
                        htmlToReadableText(body)
                    }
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

    private fun decodeHtmlEntities(input: String): String {
        if (!input.contains('&')) return input
        var out = input
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&apos;", "'")
            .replace("&nbsp;", " ")
            .replace("&ndash;", "-")
            .replace("&mdash;", "—")
            .replace("&lsquo;", "'")
            .replace("&rsquo;", "'")
            .replace("&ldquo;", "\"")
            .replace("&rdquo;", "\"")
            .replace("&hellip;", "...")
            .replace("&bull;", "•")
            .replace("&rarr;", "->")
            .replace("&larr;", "<-")
            .replace("&times;", "x")
            .replace("&copy;", "©")
            .replace("&reg;", "®")
        out = Regex("&#(\\d{1,7});").replace(out) { m ->
            val cp = m.groupValues[1].toIntOrNull()
            if (cp != null && cp in 32..0x10FFFF && Character.isValidCodePoint(cp)) {
                String(Character.toChars(cp))
            } else ""
        }
        out = Regex("&#[xX]([0-9a-fA-F]{1,6});").replace(out) { m ->
            val cp = m.groupValues[1].toIntOrNull(16)
            if (cp != null && cp in 32..0x10FFFF && Character.isValidCodePoint(cp)) {
                String(Character.toChars(cp))
            } else ""
        }
        return out
    }
}

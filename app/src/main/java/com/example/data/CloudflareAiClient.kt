package com.example.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL

data class AiChatMessage(
    val role: String, // "system" | "user" | "assistant"
    val content: String,
)

class CloudflareAiClient {

    private val accountIdRegex = Regex("""^[a-fA-F0-9]{16,64}$""")
    private val modelIdRegex = Regex("""^[a-zA-Z0-9@_./:-]{2,128}$""")
    private val connectTimeoutMs = 20_000
    private val readTimeoutMs = 60_000
    private val maxResponseBytes = 2 * 1024 * 1024

    fun validateConfig(accountId: String, apiKey: String, model: String): String? {
        val cleanAccount = accountId.trim()
        val cleanKey = apiKey.trim()
        val cleanModel = model.trim()
        if (cleanAccount.isEmpty()) {
            return "Cloudflare Account ID is required."
        }
        if (!accountIdRegex.matches(cleanAccount)) {
            return "Account ID must be a valid hex string from your Cloudflare dashboard."
        }
        if (cleanKey.isEmpty()) {
            return "Cloudflare Workers AI API token is required."
        }
        if (cleanModel.isEmpty()) {
            return "Model ID is required (for example @cf/meta/llama-3.3-70b-instruct-fp8-fast)."
        }
        if (!modelIdRegex.matches(cleanModel)) {
            return "Model ID contains invalid characters or spaces."
        }
        return null
    }

    suspend fun chatCompletion(
        accountId: String,
        apiKey: String,
        model: String,
        systemPrompt: String,
        userPrompt: String,
        temperature: Double = 0.2,
        maxTokens: Int = 3072,
        preferJsonResponse: Boolean = false,
    ): String = chatCompletion(
        accountId = accountId,
        apiKey = apiKey,
        model = model,
        messages = listOf(
            AiChatMessage("system", systemPrompt),
            AiChatMessage("user", userPrompt),
        ),
        temperature = temperature,
        maxTokens = maxTokens,
        preferJsonResponse = preferJsonResponse,
    )

    suspend fun chatCompletion(
        accountId: String,
        apiKey: String,
        model: String,
        messages: List<AiChatMessage>,
        temperature: Double = 0.2,
        maxTokens: Int = 3072,
        preferJsonResponse: Boolean = false,
    ): String = withContext(Dispatchers.IO) {
        val cleanAccount = accountId.trim()
        val cleanKey = apiKey.trim()
        val cleanModel = model.trim()
        validateConfig(cleanAccount, cleanKey, cleanModel)?.let { error ->
            throw IllegalStateException(error)
        }
        require(messages.isNotEmpty()) { "Messages cannot be empty." }

        val endpoint = "https://api.cloudflare.com/client/v4/accounts/$cleanAccount/ai/v1/chat/completions"
        val messagesJson = JSONArray().apply {
            messages.forEach { msg ->
                put(
                    JSONObject()
                        .put("role", msg.role)
                        .put("content", msg.content),
                )
            }
        }

        var useJsonMode = preferJsonResponse
        val retryDelaysMs = longArrayOf(700L, 1600L)
        var attempt = 0

        while (true) {
            val payload = JSONObject()
                .put("model", cleanModel)
                .put("messages", messagesJson)
                .put("temperature", temperature)
                .put("max_tokens", maxTokens)
                .put("stream", false)
            if (useJsonMode) {
                payload.put("response_format", JSONObject().put("type", "json_object"))
            }

            val result = try {
                postJson(
                    urlStr = endpoint,
                    bearerToken = cleanKey,
                    bodyJson = payload.toString(),
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: SocketTimeoutException) {
                if (attempt < retryDelaysMs.size) {
                    delay(retryDelaysMs[attempt++])
                    continue
                }
                throw e
            } catch (e: IOException) {
                if (attempt < retryDelaysMs.size) {
                    delay(retryDelaysMs[attempt++])
                    continue
                }
                throw e
            }

            val (statusCode, responseBody) = result
            if (statusCode in 200..299) {
                return@withContext extractCompletionText(responseBody)
            }

            // Fallback gracefully if a Workers AI model rejects OpenAI-style response_format
            if (useJsonMode && statusCode == 400 &&
                (responseBody.contains("response_format", ignoreCase = true) ||
                    responseBody.contains("json_object", ignoreCase = true) ||
                    responseBody.contains("schema", ignoreCase = true))
            ) {
                useJsonMode = false
                continue
            }

            val isTransient = statusCode == 429 || statusCode == 500 || statusCode == 502 ||
                statusCode == 503 || statusCode == 504
            if (isTransient && attempt < retryDelaysMs.size) {
                delay(retryDelaysMs[attempt++])
                continue
            }

            throw IllegalStateException(parseErrorMessage(statusCode, responseBody, cleanModel))
        }

        @Suppress("UNREACHABLE_CODE")
        throw IllegalStateException("Unreachable")
    }

    suspend fun testConnection(
        accountId: String,
        apiKey: String,
        model: String,
    ): Result<String> = try {
        val cleanModel = model.trim()
        val reply = chatCompletion(
            accountId = accountId,
            apiKey = apiKey,
            model = cleanModel,
            systemPrompt = "You are a connectivity check. Reply with a single word: OK",
            userPrompt = "ping",
            temperature = 0.0,
            maxTokens = 32,
        )
        val preview = reply.trim().take(40).ifBlank { "OK" }
        Result.success("Connected to $cleanModel ($preview)")
    } catch (e: Exception) {
        Result.failure(e)
    }

    private fun postJson(
        urlStr: String,
        bearerToken: String,
        bodyJson: String,
    ): Pair<Int, String> {
        val url = URL(urlStr)
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = connectTimeoutMs
            readTimeout = readTimeoutMs
            instanceFollowRedirects = false
            doOutput = true
            setRequestProperty("Authorization", "Bearer $bearerToken")
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Accept", "application/json")
            setRequestProperty("User-Agent", "HandsMobile-Android/2.0")
        }
        return try {
            conn.outputStream.use { out ->
                out.write(bodyJson.toByteArray(Charsets.UTF_8))
                out.flush()
            }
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

    private fun extractCompletionText(rawBody: String): String {
        val json = try {
            JSONObject(rawBody)
        } catch (e: Exception) {
            throw IllegalStateException("Cloudflare returned a non-JSON response: ${e.message}")
        }

        // OpenAI-compatible format from /ai/v1/chat/completions
        val choices = json.optJSONArray("choices")
        if (choices != null && choices.length() > 0) {
            val message = choices.optJSONObject(0)?.optJSONObject("message")
            val content = message?.opt("content")
            val text = when (content) {
                is String -> content
                is JSONArray -> buildString {
                    for (i in 0 until content.length()) {
                        val part = content.optJSONObject(i)
                        if (part != null) append(part.optString("text"))
                    }
                }
                else -> ""
            }
            if (text.isNotBlank()) return text
        }

        // Fallback for native Workers AI envelope ({ "result": { "response": "..." } })
        val resultObj = json.optJSONObject("result")
        val nativeResponse = resultObj?.optString("response").orEmpty()
        if (nativeResponse.isNotBlank()) return nativeResponse

        throw IllegalStateException("Cloudflare Workers AI returned an empty response.")
    }

    private fun parseErrorMessage(statusCode: Int, rawBody: String, model: String): String {
        val detail = try {
            val root = JSONObject(rawBody)
            val errors = root.optJSONArray("errors")
            val firstError = errors?.optJSONObject(0)?.optString("message")?.takeIf { it.isNotBlank() }
            val openaiError = root.optJSONObject("error")?.optString("message")?.takeIf { it.isNotBlank() }
            firstError ?: openaiError
        } catch (_: Exception) {
            null
        }

        return when (statusCode) {
            401 -> "Invalid Cloudflare API token (HTTP 401). Check your token and Workers AI permissions."
            403 -> detail ?: "Access denied (HTTP 403). Make sure your token has the Workers AI Read/Write permission."
            404 -> detail ?: "Account ID or model '$model' not found (HTTP 404)."
            429 -> detail ?: "Cloudflare Workers AI rate limit reached (HTTP 429). Please wait and try again."
            else -> detail ?: "Cloudflare Workers AI request failed (HTTP $statusCode)."
        }
    }

    companion object {
        /**
         * Extracts the first valid JSON object from model output, stripping optional
         * reasoning blocks (`<think>...</think>`) or markdown code fences.
         */
        fun extractActionJson(raw: String): JSONObject {
            val withoutThink = raw
                .replace(Regex("""<think>[\s\S]*?</think>""", RegexOption.IGNORE_CASE), "")
                .trim()

            // Try direct parse first
            runCatching { return JSONObject(withoutThink) }

            // Try fenced ```json ... ``` or ``` ... ``` block
            val fenceRegex = Regex("""```(?:json)?\s*([\s\S]*?)\s*```""", RegexOption.IGNORE_CASE)
            fenceRegex.findAll(withoutThink).forEach { match ->
                val inner = match.groupValues[1].trim()
                runCatching { return JSONObject(inner) }
            }

            // Fallback: scan balanced braces for valid JSON objects in the output
            var searchFrom = 0
            while (searchFrom < withoutThink.length) {
                val start = withoutThink.indexOf('{', searchFrom)
                if (start < 0) break
                var depth = 0
                var inString = false
                var escaped = false
                var closed = false
                for (i in start until withoutThink.length) {
                    val ch = withoutThink[i]
                    if (inString) {
                        if (escaped) {
                            escaped = false
                        } else if (ch == '\\') {
                            escaped = true
                        } else if (ch == '"') {
                            inString = false
                        }
                    } else {
                        when (ch) {
                            '"' -> inString = true
                            '{' -> depth += 1
                            '}' -> {
                                depth -= 1
                                if (depth == 0) {
                                    val candidate = withoutThink.substring(start, i + 1)
                                    runCatching { return JSONObject(candidate) }
                                    searchFrom = i + 1
                                    closed = true
                                    break
                                }
                            }
                        }
                    }
                }
                if (!closed) break
            }

            throw IllegalStateException("Model did not return a valid JSON action object.")
        }
    }
}

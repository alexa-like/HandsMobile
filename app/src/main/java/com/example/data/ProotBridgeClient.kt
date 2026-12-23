package com.example.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale

class ProotBridgeClient {

    fun validateLoopbackUrl(rawUrl: String): String {
        val clean = rawUrl.trim().trimEnd('/')
        require(clean.isNotEmpty()) { "Enter your local PRoot bridge URL (e.g. http://127.0.0.1:8787)." }
        val parsed = URL(clean)
        val proto = parsed.protocol.lowercase(Locale.US)
        val host = parsed.host.lowercase(Locale.US)
        require(proto == "http" && (host == "127.0.0.1" || host == "localhost")) {
            "For security, the PRoot bridge must use http://127.0.0.1:<port> or http://localhost:<port>."
        }
        require(parsed.port in 1024..65535) { "Use a port between 1024 and 65535." }
        return "$proto://$host:${parsed.port}"
    }

    suspend fun probe(rawUrl: String, rawToken: String): Result<ProotConnection> =
        withContext(Dispatchers.IO) {
            runCatching {
                val base = validateLoopbackUrl(rawUrl)
                val token = rawToken.trim()
                require(token.length >= 8) { "Bridge token must be at least 8 characters." }
                val conn = (URL("$base/health").openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 4_000
                    readTimeout = 4_000
                    setRequestProperty("Authorization", "Bearer $token")
                }
                try {
                    val code = conn.responseCode
                    if (code == 401 || code == 403) {
                        throw IllegalStateException("Token rejected by PRoot bridge (HTTP $code).")
                    }
                    if (code !in 200..299) {
                        throw IllegalStateException("PRoot bridge returned HTTP $code.")
                    }
                    val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                    val json = runCatching { JSONObject(body) }.getOrNull()
                    val distro = json?.optString("distro")?.takeIf { it.isNotBlank() } ?: "PRoot Linux"
                    ProotConnection(baseUrl = base, token = token, distroLabel = distro)
                } finally {
                    conn.disconnect()
                }
            }
        }

    suspend fun exec(connection: ProotConnection, command: String): CommandExecutionResult =
        withContext(Dispatchers.IO) {
            try {
                val payload = JSONObject().put("command", command).toString().toByteArray(Charsets.UTF_8)
                val conn = (URL("${connection.baseUrl}/exec").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 5_000
                    readTimeout = 35_000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Authorization", "Bearer ${connection.token}")
                }
                try {
                    conn.outputStream.use { it.write(payload) }
                    val code = conn.responseCode
                    val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                    val body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
                    if (code !in 200..299) {
                        return@withContext CommandExecutionResult(
                            stdout = "",
                            stderr = "PRoot bridge HTTP $code: ${body.take(400)}",
                            exitCode = 1,
                        )
                    }
                    val json = JSONObject(body)
                    CommandExecutionResult(
                        stdout = json.optString("stdout", ""),
                        stderr = json.optString("stderr", ""),
                        exitCode = json.optInt("exitCode", 0),
                    )
                } finally {
                    conn.disconnect()
                }
            } catch (e: Exception) {
                CommandExecutionResult(
                    stdout = "",
                    stderr = "PRoot bridge unreachable: ${e.message ?: "connection failed"}",
                    exitCode = 1,
                )
            }
        }

    companion object {
        const val DEFAULT_URL = "http://127.0.0.1:8787"

        /**
         * Self-contained loopback-only bridge script the user runs inside their own
         * Termux or PRoot distro (requires python3). Binds strictly to 127.0.0.1.
         */
        fun buildTermuxBridgeScript(tokenPlaceholder: String = "YOUR_SECRET_TOKEN"): String = """
mkdir -p ~/handsmobile-workspace
cat > ~/handsmobile-proot-bridge.py <<'PY'
import hmac, json, os, subprocess
from http.server import BaseHTTPRequestHandler, HTTPServer

TOKEN = os.environ.get("HM_TOKEN", "$tokenPlaceholder")
WORKDIR = os.path.expanduser("~/handsmobile-workspace")
os.makedirs(WORKDIR, exist_ok=True)

class Handler(BaseHTTPRequestHandler):
    def _auth(self):
        hdr = self.headers.get("Authorization", "")
        return hdr.startswith("Bearer ") and hmac.compare_digest(hdr[7:], TOKEN)

    def _json(self, code, data):
        raw = json.dumps(data).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if not self._auth():
            return self._json(401, {"error": "unauthorized"})
        if self.path == "/health":
            return self._json(200, {"ok": True, "distro": os.environ.get("PROOT_DISTRO", "Termux/PRoot")})
        return self._json(404, {"error": "not found"})

    def do_POST(self):
        if not self._auth():
            return self._json(401, {"error": "unauthorized"})
        if self.path != "/exec":
            return self._json(404, {"error": "not found"})
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        cmd = str(body.get("command", "")).strip()
        if not cmd:
            return self._json(400, {"stdout": "", "stderr": "empty command", "exitCode": 1})
        try:
            proc = subprocess.run(cmd, shell=True, cwd=WORKDIR, capture_output=True, text=True, timeout=30)
            self._json(200, {"stdout": proc.stdout[-12000:], "stderr": proc.stderr[-8000:], "exitCode": proc.returncode})
        except subprocess.TimeoutExpired:
            self._json(200, {"stdout": "", "stderr": "Command timed out after 30s.", "exitCode": 124})

    def log_message(self, *args):
        pass

print("HandsMobile PRoot bridge listening on http://127.0.0.1:8787")
HTTPServer(("127.0.0.1", 8787), Handler).serve_forever()
PY
HM_TOKEN="$tokenPlaceholder" python3 ~/handsmobile-proot-bridge.py
""".trimIndent()
    }
}

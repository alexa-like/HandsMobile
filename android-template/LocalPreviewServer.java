package ai.handsmb;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Private loopback static HTTP server (127.0.0.1:0) that lets the Android WebView
 * live-preview Phone Linux projects completely offline with ES modules, assets,
 * and strict canonical path-traversal protection.
 */
public final class LocalPreviewServer {
    private static final Object LOCK = new Object();
    private static final Map<String, String> MIME_TYPES = new HashMap<>();

    static {
        MIME_TYPES.put(".html", "text/html; charset=utf-8");
        MIME_TYPES.put(".htm", "text/html; charset=utf-8");
        MIME_TYPES.put(".css", "text/css; charset=utf-8");
        MIME_TYPES.put(".js", "application/javascript; charset=utf-8");
        MIME_TYPES.put(".mjs", "application/javascript; charset=utf-8");
        MIME_TYPES.put(".json", "application/json; charset=utf-8");
        MIME_TYPES.put(".svg", "image/svg+xml");
        MIME_TYPES.put(".png", "image/png");
        MIME_TYPES.put(".jpg", "image/jpeg");
        MIME_TYPES.put(".jpeg", "image/jpeg");
        MIME_TYPES.put(".gif", "image/gif");
        MIME_TYPES.put(".webp", "image/webp");
        MIME_TYPES.put(".ico", "image/x-icon");
        MIME_TYPES.put(".woff", "font/woff");
        MIME_TYPES.put(".woff2", "font/woff2");
        MIME_TYPES.put(".ttf", "font/ttf");
        MIME_TYPES.put(".txt", "text/plain; charset=utf-8");
        MIME_TYPES.put(".md", "text/markdown; charset=utf-8");
        MIME_TYPES.put(".xml", "application/xml; charset=utf-8");
        MIME_TYPES.put(".wasm", "application/wasm");
    }

    private static volatile LocalPreviewServer instance;

    private final ServerSocket serverSocket;
    private final ExecutorService workers;
    private volatile File activeRoot;

    private LocalPreviewServer() throws IOException {
        this.serverSocket = new ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"));
        this.workers = Executors.newFixedThreadPool(4, runnable -> {
            Thread t = new Thread(runnable, "handsmobile-preview-worker");
            t.setDaemon(true);
            return t;
        });

        Thread acceptThread = new Thread(this::acceptLoop, "handsmobile-preview-accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    public static LocalPreviewServer ensureStarted(File projectRoot) throws IOException {
        synchronized (LOCK) {
            if (instance == null || instance.serverSocket.isClosed()) {
                instance = new LocalPreviewServer();
            }
            instance.activeRoot = projectRoot;
            return instance;
        }
    }

    public int getPort() {
        return serverSocket.getLocalPort();
    }

    public String getBaseUrl() {
        return "http://127.0.0.1:" + getPort();
    }

    public void setActiveRoot(File projectRoot) {
        this.activeRoot = projectRoot;
    }

    private void acceptLoop() {
        while (!serverSocket.isClosed()) {
            try {
                final Socket socket = serverSocket.accept();
                workers.execute(() -> handleClient(socket));
            } catch (IOException e) {
                if (serverSocket.isClosed()) {
                    break;
                }
            }
        }
    }

    private void handleClient(Socket socket) {
        try {
            socket.setSoTimeout(15000);
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream());
            OutputStream out = socket.getOutputStream();

            String reqLine = readAsciiLine(in, 4096);
            if (reqLine == null || reqLine.isEmpty()) {
                return;
            }
            String[] parts = reqLine.split("\\s+");
            if (parts.length < 2) {
                writeText(out, 400, "Bad Request", "Bad request");
                return;
            }
            String method = parts[0].toUpperCase(Locale.US);
            if (!"GET".equals(method) && !"HEAD".equals(method)) {
                writeText(out, 405, "Method Not Allowed", "Method not allowed");
                return;
            }

            // Drain headers
            String line;
            while ((line = readAsciiLine(in, 4096)) != null && !line.isEmpty()) {
                // ignore
            }

            File root = this.activeRoot;
            if (root == null || !root.isDirectory()) {
                writeText(out, 404, "Not Found", "No active Phone Linux project.");
                return;
            }

            String rawPath = parts[1];
            int qIdx = rawPath.indexOf('?');
            if (qIdx >= 0) {
                rawPath = rawPath.substring(0, qIdx);
            }
            String decoded = URLDecoder.decode(rawPath, "UTF-8");
            if (decoded.isEmpty() || "/".equals(decoded)) {
                decoded = "/index.html";
            }
            while (decoded.startsWith("/")) {
                decoded = decoded.substring(1);
            }

            File candidate = resolveSafeFile(root, decoded);
            if (candidate == null) {
                writeText(out, 403, "Forbidden", "Forbidden");
                return;
            }
            if (candidate.isDirectory()) {
                File idx = new File(candidate, "index.html");
                if (idx.isFile()) {
                    candidate = idx;
                }
            }
            if (!candidate.isFile()) {
                // Check dist/index.html fallback if project is a built SPA
                if ("index.html".equals(decoded)) {
                    File distIdx = new File(root, "dist/index.html");
                    if (distIdx.isFile()) {
                        candidate = distIdx;
                    }
                }
            }
            if (!candidate.isFile()) {
                if ("index.html".equals(decoded)) {
                    String[] rootEntries = root.list();
                    boolean empty = rootEntries == null || rootEntries.length == 0;
                    String heading = empty ? "Workspace is empty" : "No web preview entry yet";
                    String message = empty
                        ? "Ask the agent to build anything in the best language or framework for your goal."
                        : "Open Code or Terminal to inspect or run non-web or unbuilt projects, or build to dist/index.html.";
                    byte[] page = (
                        "<!doctype html><html lang=\"en\"><head><meta charset=\"UTF-8\"/>"
                            + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1.0\"/>"
                            + "<title>" + heading + "</title></head>"
                            + "<body style=\"margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;"
                            + "font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a\">"
                            + "<main style=\"max-width:440px;text-align:center\">"
                            + "<h1 style=\"font-size:18px;font-weight:600;margin:0 0 8px\">" + heading + "</h1>"
                            + "<p style=\"font-size:13px;line-height:1.6;color:#475569;margin:0\">" + message + "</p>"
                            + "</main></body></html>"
                    ).getBytes(StandardCharsets.UTF_8);
                    String headers =
                        "HTTP/1.1 200 OK\r\n"
                            + "Content-Type: text/html; charset=utf-8\r\n"
                            + "Content-Length: " + page.length + "\r\n"
                            + "Cache-Control: no-store\r\n"
                            + "Connection: close\r\n\r\n";
                    out.write(headers.getBytes(StandardCharsets.US_ASCII));
                    if ("GET".equals(method)) {
                        out.write(page);
                    }
                    out.flush();
                    return;
                }
                writeText(out, 404, "Not Found", "File not found: " + decoded);
                return;
            }

            String mime = getMimeType(candidate.getName());
            byte[] body = readFileBytes(candidate);
            if (mime.startsWith("text/html")) {
                String html = new String(body, StandardCharsets.UTF_8);
                body = injectErrorBridge(html).getBytes(StandardCharsets.UTF_8);
            }

            String headers =
                "HTTP/1.1 200 OK\r\n"
                    + "Content-Type: " + mime + "\r\n"
                    + "Content-Length: " + body.length + "\r\n"
                    + "Cache-Control: no-store\r\n"
                    + "Connection: close\r\n\r\n";
            out.write(headers.getBytes(StandardCharsets.US_ASCII));
            if ("GET".equals(method)) {
                out.write(body);
            }
            out.flush();
        } catch (Throwable ignored) {
            // Socket closed or malformed request
        } finally {
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }

    private static File resolveSafeFile(File root, String relPath) throws IOException {
        if (relPath.contains("\0") || relPath.contains("\\")) {
            return null;
        }
        String rootCanon = root.getCanonicalPath();
        File target = new File(root, relPath);
        String targetCanon = target.getCanonicalPath();
        if (!targetCanon.equals(rootCanon) && !targetCanon.startsWith(rootCanon + File.separator)) {
            return null;
        }
        return target;
    }

    private static String getMimeType(String fileName) {
        int dot = fileName.lastIndexOf('.');
        if (dot >= 0) {
            String ext = fileName.substring(dot).toLowerCase(Locale.US);
            String mapped = MIME_TYPES.get(ext);
            if (mapped != null) {
                return mapped;
            }
        }
        return "application/octet-stream";
    }

    private static String injectErrorBridge(String html) {
        String bridge =
            "<script>(function(){"
                + "function post(kind,msg,source,line,col){try{parent.postMessage({type:'handsmobile-preview-error',kind:kind,message:String(msg||'Error'),source:source?String(source):undefined,line:line||undefined,column:col||undefined},'*');}catch(e){}}"
                + "window.addEventListener('error',function(e){post('runtime',e.message,e.filename,e.lineno,e.colno);});"
                + "window.addEventListener('unhandledrejection',function(e){post('promise',e.reason&&e.reason.message?e.reason.message:String(e.reason));});"
                + "})();</script>";
        if (html.contains("</head>")) {
            return html.replace("</head>", bridge + "</head>");
        }
        return bridge + html;
    }

    private static void writeText(OutputStream out, int code, String reason, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        String headers =
            "HTTP/1.1 " + code + " " + reason + "\r\n"
                + "Content-Type: text/plain; charset=utf-8\r\n"
                + "Content-Length: " + bytes.length + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        out.write(bytes);
        out.flush();
    }

    private static String readAsciiLine(InputStream in, int maxLen) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream(128);
        int b;
        boolean sawAny = false;
        while ((b = in.read()) != -1) {
            sawAny = true;
            if (b == '\n') break;
            if (b != '\r') {
                if (buf.size() >= maxLen) {
                    throw new IOException("Header line too long");
                }
                buf.write(b);
            }
        }
        if (!sawAny && b == -1) return null;
        return new String(buf.toByteArray(), StandardCharsets.US_ASCII);
    }

    private static byte[] readFileBytes(File file) throws IOException {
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
}

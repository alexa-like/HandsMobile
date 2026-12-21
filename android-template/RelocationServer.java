package ai.handsmb;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * In-process loopback HTTP server used by apt's DPkg::Pre-Install-Pkgs hook
 * and the dpkg wrapper to relocate newly downloaded Termux .deb archives
 * without spawning /system/bin/app_process (which breaks under Termux LD_LIBRARY_PATH
 * or SELinux /dalvik-cache restrictions on newer Android devices).
 */
public final class RelocationServer {
    private static final int MAX_BODY_BYTES = 2 * 1024 * 1024;
    private static final Object START_LOCK = new Object();
    private static final Object RELOC_LOCK = new Object();

    private static volatile RelocationServer instance;

    private final ServerSocket serverSocket;
    private final String token;
    private final ExecutorService workers;

    private RelocationServer() throws IOException {
        this.serverSocket = new ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"));
        this.token = generateToken();
        this.workers = Executors.newFixedThreadPool(2, runnable -> {
            Thread t = new Thread(runnable, "handsmobile-reloc-worker");
            t.setDaemon(true);
            return t;
        });

        Thread acceptThread = new Thread(this::acceptLoop, "handsmobile-reloc-accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    public static RelocationServer ensureStarted() throws IOException {
        RelocationServer current = instance;
        if (current != null && !current.serverSocket.isClosed()) {
            return current;
        }
        synchronized (START_LOCK) {
            current = instance;
            if (current == null || current.serverSocket.isClosed()) {
                current = new RelocationServer();
                instance = current;
            }
            return current;
        }
    }

    public int getPort() {
        return serverSocket.getLocalPort();
    }

    public String getToken() {
        return token;
    }

    public String getRelocateUrl() {
        return "http://127.0.0.1:" + getPort() + "/relocate";
    }

    public String getHealthUrl() {
        return "http://127.0.0.1:" + getPort() + "/health";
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
            socket.setSoTimeout(30000);
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream());
            OutputStream out = socket.getOutputStream();

            String requestLine = readAsciiLine(in, 8192);
            if (requestLine == null || requestLine.isEmpty()) {
                return;
            }
            String[] reqParts = requestLine.split("\\s+");
            if (reqParts.length < 2) {
                writeResponse(out, 400, "Bad Request", "Malformed request line\n");
                return;
            }
            String method = reqParts[0].toUpperCase(Locale.US);
            String path = reqParts[1];
            int queryIdx = path.indexOf('?');
            if (queryIdx >= 0) {
                path = path.substring(0, queryIdx);
            }

            String authHeader = "";
            int contentLength = 0;
            boolean expectContinue = false;

            String headerLine;
            while ((headerLine = readAsciiLine(in, 8192)) != null && !headerLine.isEmpty()) {
                int colon = headerLine.indexOf(':');
                if (colon <= 0) {
                    continue;
                }
                String name = headerLine.substring(0, colon).trim().toLowerCase(Locale.US);
                String val = headerLine.substring(colon + 1).trim();
                if ("authorization".equals(name)) {
                    authHeader = val;
                } else if ("content-length".equals(name)) {
                    try {
                        contentLength = Math.max(0, Integer.parseInt(val));
                    } catch (NumberFormatException ignored) {
                        writeResponse(out, 400, "Bad Request", "Invalid Content-Length\n");
                        return;
                    }
                } else if ("expect".equals(name) && "100-continue".equalsIgnoreCase(val)) {
                    expectContinue = true;
                }
            }

            if (contentLength > MAX_BODY_BYTES) {
                writeResponse(out, 413, "Payload Too Large", "Request body exceeds limit\n");
                return;
            }

            if (!isAuthorized(authHeader)) {
                writeResponse(out, 401, "Unauthorized", "Invalid relocation token\n");
                return;
            }

            if (expectContinue) {
                out.write("HTTP/1.1 100 Continue\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
                out.flush();
            }

            byte[] bodyBytes = contentLength > 0 ? readExactBytes(in, contentLength) : new byte[0];

            if ("GET".equals(method) && "/health".equals(path)) {
                writeResponse(out, 200, "OK", "ok:" + TermuxRelocation.APP_PKG + "\n");
                return;
            }

            if ("POST".equals(method) && "/relocate".equals(path)) {
                String body = new String(bodyBytes, StandardCharsets.UTF_8);
                String[] rawLines = body.split("\r?\n");
                Set<String> debPaths = new LinkedHashSet<>();
                for (String raw : rawLines) {
                    String trimmed = raw.trim();
                    if (!trimmed.isEmpty() && trimmed.endsWith(".deb")) {
                        debPaths.add(trimmed);
                    }
                }

                int relocated = 0;
                synchronized (RELOC_LOCK) {
                    for (String debPath : debPaths) {
                        File f = new File(debPath);
                        if (f.isFile()) {
                            RelocateCli.relocateDebFile(f);
                            relocated++;
                        }
                    }
                }
                writeResponse(out, 200, "OK", "relocated:" + relocated + "\n");
                return;
            }

            writeResponse(out, 404, "Not Found", "Unknown endpoint: " + path + "\n");
        } catch (Throwable t) {
            try {
                String msg = t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName();
                writeResponse(socket.getOutputStream(), 500, "Internal Server Error", "Relocation error: " + msg + "\n");
            } catch (IOException ignored) {
                // Socket already closed
            }
        } finally {
            try {
                socket.close();
            } catch (IOException ignored) {
                // Best-effort close
            }
        }
    }

    private boolean isAuthorized(String authHeader) {
        if (authHeader == null || !authHeader.startsWith("Bearer ")) {
            return false;
        }
        String supplied = authHeader.substring("Bearer ".length()).trim();
        return MessageDigest.isEqual(
            supplied.getBytes(StandardCharsets.UTF_8),
            token.getBytes(StandardCharsets.UTF_8)
        );
    }

    private static String readAsciiLine(InputStream in, int maxLen) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream(128);
        int b;
        boolean sawAny = false;
        while ((b = in.read()) != -1) {
            sawAny = true;
            if (b == '\n') {
                break;
            }
            if (b != '\r') {
                if (buf.size() >= maxLen) {
                    throw new IOException("HTTP header line too long");
                }
                buf.write(b);
            }
        }
        if (!sawAny && b == -1) {
            return null;
        }
        return new String(buf.toByteArray(), StandardCharsets.US_ASCII);
    }

    private static byte[] readExactBytes(InputStream in, int length) throws IOException {
        byte[] data = new byte[length];
        int offset = 0;
        while (offset < length) {
            int n = in.read(data, offset, length - offset);
            if (n < 0) {
                throw new EOFException("Unexpected EOF reading HTTP request body");
            }
            offset += n;
        }
        return data;
    }

    private static void writeResponse(OutputStream out, int code, String reason, String body) throws IOException {
        byte[] bodyBytes = body.getBytes(StandardCharsets.UTF_8);
        String headers =
            "HTTP/1.1 " + code + " " + reason + "\r\n"
                + "Content-Type: text/plain; charset=utf-8\r\n"
                + "Content-Length: " + bodyBytes.length + "\r\n"
                + "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        out.write(bodyBytes);
        out.flush();
    }

    private static String generateToken() {
        byte[] bytes = new byte[16];
        new SecureRandom().nextBytes(bytes);
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }
}

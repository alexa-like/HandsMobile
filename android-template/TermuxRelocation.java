package ai.handsmb;

import android.system.Os;
import android.system.OsConstants;
import android.system.StructStat;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Performs exact 10-byte in-place relocation from "com.termux" to "ai.handsmb"
 * across extracted Termux bootstrap files, ELF binaries, scripts, symlinks,
 * and unpacked .deb package trees.
 */
public final class TermuxRelocation {
    public static final String TERMUX_PKG = "com.termux";
    public static final String APP_PKG = "ai.handsmb";

    private static final byte[] SRC_BYTES = TERMUX_PKG.getBytes(StandardCharsets.US_ASCII);
    private static final byte[] DST_BYTES = APP_PKG.getBytes(StandardCharsets.US_ASCII);
    private static final byte[] SUFFIX_TERMUXAM = ".termuxam".getBytes(StandardCharsets.US_ASCII);
    private static final byte[] SUFFIX_X11 = ".x11.".getBytes(StandardCharsets.US_ASCII);

    private static final Set<String> SKIP_EXTENSIONS = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList("apk", "jar", "zip", "aar", "whl", "dex", "jmod"))
    );

    private TermuxRelocation() {}

    public static String replacePackageString(String input) {
        if (input == null || !input.contains(TERMUX_PKG)) {
            return input;
        }
        byte[] bytes = input.getBytes(StandardCharsets.UTF_8);
        if (!patchBytesInPlace(bytes, bytes.length)) {
            return input;
        }
        return new String(bytes, StandardCharsets.UTF_8);
    }

    public static boolean shouldSkipFile(File file) {
        String name = file.getName();
        if (name.contains("com.termux.termuxam") || name.contains("com.termux.x11.")) {
            return true;
        }
        int dot = name.lastIndexOf('.');
        if (dot < 0 || dot == name.length() - 1) {
            return false;
        }
        String ext = name.substring(dot + 1).toLowerCase(Locale.US);
        return SKIP_EXTENSIONS.contains(ext);
    }

    public static boolean isSymlink(File file) {
        try {
            StructStat st = Os.lstat(file.getAbsolutePath());
            return OsConstants.S_ISLNK(st.st_mode);
        } catch (Throwable ignored) {
            return false;
        }
    }

    public static boolean relocateSymlink(File linkFile) {
        try {
            String target = Os.readlink(linkFile.getAbsolutePath());
            String patched = replacePackageString(target);
            if (!target.equals(patched)) {
                // Recreate symlink with patched target
                //noinspection ResultOfMethodCallIgnored
                linkFile.delete();
                Os.symlink(patched, linkFile.getAbsolutePath());
                return true;
            }
        } catch (Throwable ignored) {
            // Best-effort symlink inspection
        }
        return false;
    }

    public static boolean relocateFileContents(File file) throws IOException {
        if (!file.isFile() || shouldSkipFile(file)) {
            return false;
        }
        long length = file.length();
        if (length < SRC_BYTES.length) {
            return false;
        }

        // Fast small-file path (<= 4 MB)
        if (length <= 4 * 1024 * 1024) {
            byte[] data = readAllBytes(file);
            if (!patchBytesInPlace(data, data.length)) {
                return false;
            }
            try (FileOutputStream fos = new FileOutputStream(file, false)) {
                fos.write(data);
            }
            return true;
        }

        // Streaming chunked path for large shared libraries / binaries without shifting offsets
        final int chunkSize = 256 * 1024;
        final int overlap = 32;
        byte[] buf = new byte[chunkSize + overlap];
        boolean anyChanged = false;

        try (RandomAccessFile raf = new RandomAccessFile(file, "rw")) {
            long pos = 0;
            while (pos < length) {
                raf.seek(pos);
                int read = raf.read(buf, 0, (int) Math.min(buf.length, length - pos));
                if (read < SRC_BYTES.length) {
                    break;
                }
                boolean changed = patchBytesInPlace(buf, read);
                if (changed) {
                    anyChanged = true;
                    raf.seek(pos);
                    raf.write(buf, 0, read);
                }
                if (pos + read >= length) {
                    break;
                }
                pos += Math.max(1, read - overlap);
            }
        }
        return anyChanged;
    }

    /**
     * Recursively relocates all file contents, symlink targets, and paths containing
     * "com.termux" inside rootDir. Safe to invoke on extracted bootstrap or .deb trees.
     */
    public static int relocateTree(File rootDir) throws IOException {
        if (rootDir == null || !rootDir.exists()) {
            return 0;
        }
        int modifiedCount = 0;
        modifiedCount += relocateEntriesRecursive(rootDir);
        modifiedCount += renameMatchingPathsRecursive(rootDir);
        return modifiedCount;
    }

    private static int relocateEntriesRecursive(File dir) throws IOException {
        File[] children = dir.listFiles();
        if (children == null) {
            return 0;
        }
        int count = 0;
        for (File child : children) {
            if (isSymlink(child)) {
                if (relocateSymlink(child)) {
                    count++;
                }
            } else if (child.isDirectory()) {
                count += relocateEntriesRecursive(child);
            } else if (child.isFile()) {
                if (relocateFileContents(child)) {
                    count++;
                }
            }
        }
        return count;
    }

    private static int renameMatchingPathsRecursive(File dir) throws IOException {
        File[] children = dir.listFiles();
        if (children == null) {
            return 0;
        }
        int renamedCount = 0;
        for (File child : children) {
            if (!isSymlink(child) && child.isDirectory()) {
                renamedCount += renameMatchingPathsRecursive(child);
            }
            String name = child.getName();
            if (name.contains(TERMUX_PKG)
                && !name.contains("com.termux.termuxam")
                && !name.contains("com.termux.x11.")) {
                String renamed = replacePackageString(name);
                if (!renamed.equals(name)) {
                    File dest = new File(child.getParentFile(), renamed);
                    moveOrMerge(child, dest);
                    renamedCount++;
                }
            }
        }
        return renamedCount;
    }

    private static void moveOrMerge(File src, File dst) throws IOException {
        if (!dst.exists() && !isSymlink(dst)) {
            if (src.renameTo(dst)) {
                return;
            }
        }
        if (!isSymlink(src) && src.isDirectory()) {
            if (!dst.exists()) {
                //noinspection ResultOfMethodCallIgnored
                dst.mkdirs();
            }
            File[] children = src.listFiles();
            if (children != null) {
                for (File child : children) {
                    moveOrMerge(child, new File(dst, child.getName()));
                }
            }
            //noinspection ResultOfMethodCallIgnored
            src.delete();
        } else {
            if (dst.exists() || isSymlink(dst)) {
                //noinspection ResultOfMethodCallIgnored
                dst.delete();
            }
            if (!src.renameTo(dst)) {
                byte[] bytes = readAllBytes(src);
                try (FileOutputStream fos = new FileOutputStream(dst, false)) {
                    fos.write(bytes);
                }
                //noinspection ResultOfMethodCallIgnored
                src.delete();
            }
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

    public static boolean patchBytesInPlace(byte[] buf, int len) {
        if (buf == null || len < SRC_BYTES.length) {
            return false;
        }
        boolean modified = false;
        int limit = len - SRC_BYTES.length;
        for (int i = 0; i <= limit; i++) {
            if (buf[i] != 'c') {
                continue;
            }
            if (matchesAt(buf, i, len, SRC_BYTES)) {
                int after = i + SRC_BYTES.length;
                if (matchesAt(buf, after, len, SUFFIX_TERMUXAM)
                    || matchesAt(buf, after, len, SUFFIX_X11)) {
                    continue;
                }
                System.arraycopy(DST_BYTES, 0, buf, i, DST_BYTES.length);
                modified = true;
                i += DST_BYTES.length - 1;
            }
        }
        return modified;
    }

    private static boolean matchesAt(byte[] buf, int offset, int len, byte[] pattern) {
        if (offset < 0 || offset + pattern.length > len) {
            return false;
        }
        for (int j = 0; j < pattern.length; j++) {
            if (buf[offset + j] != pattern[j]) {
                return false;
            }
        }
        return true;
    }
}

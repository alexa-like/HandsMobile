package ai.handsmb;

import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/**
 * CLI helper invoked via Android's /system/bin/app_process from apt's DPkg::Pre-Install-Pkgs
 * hook and our dpkg wrapper so newly downloaded Termux .deb packages are relocated to
 * /data/data/ai.handsmb/files/usr before dpkg unpacks them.
 */
public final class RelocateCli {
    private static final String PREFIX = "/data/data/" + TermuxRelocation.APP_PKG + "/files/usr";

    private RelocateCli() {}

    public static void main(String[] args) {
        if (args == null || args.length == 0) {
            System.exit(0);
            return;
        }

        if ("--self-test".equals(args[0])) {
            System.out.println("ok:" + TermuxRelocation.APP_PKG);
            System.exit(0);
            return;
        }

        try {
            if ("--apt-stdin".equals(args[0])) {
                BufferedReader reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
                String line;
                while ((line = reader.readLine()) != null) {
                    String trimmed = line.trim();
                    if (trimmed.endsWith(".deb")) {
                        File f = new File(trimmed);
                        if (f.isFile()) {
                            relocateDebFile(f);
                        }
                    }
                }
            } else {
                for (String arg : args) {
                    if (arg == null || arg.trim().isEmpty()) {
                        continue;
                    }
                    File target = new File(arg);
                    if (target.isFile() && arg.endsWith(".deb")) {
                        relocateDebFile(target);
                    } else if (target.isDirectory()) {
                        TermuxRelocation.relocateTree(target);
                    } else if (target.isFile()) {
                        TermuxRelocation.relocateFileContents(target);
                    }
                }
            }
            System.exit(0);
        } catch (Throwable t) {
            System.err.println("HandsMobile RelocateCli failed: " + t.getMessage());
            t.printStackTrace(System.err);
            System.exit(1);
        }
    }

    public static void relocateDebFile(File debFile) throws IOException, InterruptedException {
        File tmpBase = new File(PREFIX, "tmp");
        if (!tmpBase.exists()) {
            //noinspection ResultOfMethodCallIgnored
            tmpBase.mkdirs();
        }
        File workDir = new File(tmpBase, "reloc-" + UUID.randomUUID().toString());
        if (!workDir.mkdirs()) {
            throw new IOException("Could not create temp dir: " + workDir.getAbsolutePath());
        }

        try {
            File extractDir = new File(workDir, "pkg");
            if (!extractDir.mkdirs()) {
                throw new IOException("Could not create extract dir: " + extractDir.getAbsolutePath());
            }

            String dpkgDeb = findDpkgDeb();
            runProcess(dpkgDeb, "-R", debFile.getAbsolutePath(), extractDir.getAbsolutePath());

            int patchedFiles = TermuxRelocation.relocateTree(extractDir);
            boolean hasRelocatedRoot = new File(extractDir, "data/data/" + TermuxRelocation.APP_PKG).exists();

            if (patchedFiles == 0 && !hasRelocatedRoot) {
                return;
            }

            File rebuiltDeb = new File(workDir, "rebuilt.deb");
            runProcess(dpkgDeb, "-b", extractDir.getAbsolutePath(), rebuiltDeb.getAbsolutePath());

            if (!rebuiltDeb.isFile() || rebuiltDeb.length() == 0) {
                throw new IOException("dpkg-deb produced empty archive for " + debFile.getName());
            }

            if (debFile.exists() && !debFile.delete()) {
                throw new IOException("Could not replace original deb: " + debFile.getAbsolutePath());
            }
            if (!rebuiltDeb.renameTo(debFile)) {
                copyAndDelete(rebuiltDeb, debFile);
            }
        } finally {
            deleteRecursive(workDir);
        }
    }

    private static String findDpkgDeb() {
        File f = new File(PREFIX + "/bin/dpkg-deb");
        return f.isFile() ? f.getAbsolutePath() : "dpkg-deb";
    }

    private static void runProcess(String... cmd) throws IOException, InterruptedException {
        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.environment().put("PREFIX", PREFIX);
        pb.environment().put("TMPDIR", PREFIX + "/tmp");
        pb.environment().put("LD_LIBRARY_PATH", PREFIX + "/lib");
        pb.environment().put("PATH", PREFIX + "/bin:/system/bin:/system/xbin");
        pb.redirectErrorStream(true);
        Process p = pb.start();
        StringBuilder out = new StringBuilder();
        try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) {
                if (out.length() < 4096) {
                    out.append(line).append('\n');
                }
            }
        }
        int code = p.waitFor();
        if (code != 0) {
            throw new IOException(cmd[0] + " exited with " + code + ": " + out);
        }
    }

    private static void copyAndDelete(File src, File dst) throws IOException {
        try (java.io.FileInputStream in = new java.io.FileInputStream(src);
             java.io.FileOutputStream out = new java.io.FileOutputStream(dst, false)) {
            byte[] buf = new byte[32768];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        src.delete();
    }

    private static void deleteRecursive(File dir) {
        if (dir == null || !dir.exists()) return;
        File[] children = dir.listFiles();
        if (children != null) {
            for (File c : children) {
                if (!TermuxRelocation.isSymlink(c) && c.isDirectory()) {
                    deleteRecursive(c);
                } else {
                    //noinspection ResultOfMethodCallIgnored
                    c.delete();
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        dir.delete();
    }
}

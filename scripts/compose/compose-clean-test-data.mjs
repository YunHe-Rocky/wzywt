import { readFileSync, copyFileSync, constants, existsSync, openSync, readSync, closeSync, statSync, readdirSync, lstatSync, chownSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { runtimeEnvironment } from "../../docker/runtime-env.mjs";
import { assertContainerStorage } from "./compose-storage.mjs";

export function fileDigest(file) {
  const fd = openSync(file, "r"), hash = createHash("sha256"), buffer = Buffer.alloc(1024 * 1024);
  try { for (;;) { const bytes = readSync(fd, buffer, 0, buffer.length, null); if (!bytes) break; hash.update(buffer.subarray(0, bytes)); } }
  finally { closeSync(fd); }
  return hash.digest("hex");
}
export function cleanupTarget(environment) {
  const url = new URL(runtimeEnvironment(environment).DATABASE_URL);
  return { host: url.hostname, port: url.port || "3306", database: decodeURIComponent(url.pathname.slice(1)) };
}
export function composeBackup(directory, environment, mount = "/cleanup-backup") {
  const metadata = JSON.parse(readFileSync(resolve(mount, "cleanup-meta.json"), "utf8"));
  const source = resolve(mount, "database.sql");
  if (metadata.version !== 1 || JSON.stringify(metadata.target) !== JSON.stringify(cleanupTarget(environment))
    || !existsSync(source) || statSync(source).size === 0 || fileDigest(source) !== metadata.sqlSha256) {
    throw new Error("Compose SQL backup target or checksum does not match; no test records were deleted");
  }
  const output = resolve(directory, "database.sql");
  copyFileSync(source, output, constants.COPYFILE_EXCL);
  if (fileDigest(output) !== metadata.sqlSha256) throw new Error("Copied SQL backup checksum mismatch; no test records were deleted");
  return output;
}
export async function runComposeCleanup(args = process.argv.slice(2), {
  environment: source = process.env, readMountInfo,
  loadCleanup = () => import("../database/clean-test-data.mjs"),
} = {}) {
  if (args.length > 1 || args.some(arg => !["--check", "--apply", "--dry-run"].includes(arg))) throw new Error("Expected --check, --dry-run or --apply");
  if (source.APP_RUNTIME !== "docker") throw new Error("Use node scripts/compose.mjs clean-test-data from the Docker host");
  const environment = runtimeEnvironment(source);
  // --entrypoint node bypasses the regular Docker entrypoint; check this
  // container's actual mounts again before loading any database cleanup code.
  assertContainerStorage(environment.STORAGE_MODE, readMountInfo);
  const { runCleanup } = await loadCleanup();
  if (args[0] === "--check") { console.log("[compose-cleanup] cleanup code available in selected image"); return; }
  if (args[0] !== "--apply") return runCleanup(["--dry-run"], { environment });
  try {
    return await runCleanup(["--apply", "--backup-dir", "/cleanup-backup/cleanup-records"], {
      environment, backupDatabase: (directory, selected) => composeBackup(directory, selected),
    });
  } finally {
    // Preserve private backup permissions while returning newly created files to
    // the host backup owner's UID/GID. Only this fixed batch subtree is visited.
    const owner = statSync("/cleanup-backup");
    const restore = path => {
      const info = lstatSync(path);
      if (info.isSymbolicLink()) return;
      if (info.isDirectory()) for (const name of readdirSync(path)) restore(resolve(path, name));
      chownSync(path, owner.uid, owner.gid);
    };
    if (existsSync("/cleanup-backup/cleanup-records")) restore("/cleanup-backup/cleanup-records");
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runComposeCleanup().catch(error => {
    console.error("[compose-cleanup] " + (error.code ? "Operation failed: " + error.code : String(error.message).replace(/mysql:\/\/[^\s"']+/g, "[hidden connection]")));
    process.exitCode = 1;
  });
}

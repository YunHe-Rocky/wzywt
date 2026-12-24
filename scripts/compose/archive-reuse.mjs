import { chmodSync, constants, copyFileSync, linkSync, lstatSync, readFileSync, readdirSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fileDigest } from "./compose-clean-test-data.mjs";

const archiveNames = new Set(["media.tar.gz", "hero-assets.tar.gz"]);
const directoryPattern = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9]{8}$/;

export function archiveReuseMode(config, storage) {
  const mode = config.COMPOSE_BACKUP_REUSE || "off";
  if (!["off", "reflink", "hardlink"].includes(mode)) throw new Error("COMPOSE_BACKUP_REUSE must be off, reflink or hardlink");
  if (mode !== "off" && storage.mode !== "volume") throw new Error("Backup reuse requires volume storage and a local backup directory");
  return mode;
}

// A normal backup must be able to proceed when previous exports are missing,
// corrupt, or backed by a filesystem that cannot share blocks.
export function previousExport(root, project, current) {
  let contents;
  try { contents = readdirSync(root, { withFileTypes: true }); }
  catch { return; }
  const entries = contents.filter(entry => entry.isDirectory() && directoryPattern.test(entry.name))
    .map(entry => entry.name).sort().reverse();
  for (const name of entries) {
    const dir = join(root, name);
    if (dir === current) continue;
    try {
      const path = join(dir, "manifest.json");
      const meta = lstatSync(path);
      if (!meta.isFile() || meta.size > 65_536) continue;
      const manifest = JSON.parse(readFileSync(path, "utf8"));
      if (manifest.complete === true && manifest.storageMode === "volume" && manifest.project === project) {
        return { dir, archives: manifest.archives };
      }
    } catch { /* Interrupted or unreadable export. */ }
  }
}

// Always finish a fresh tar stream before comparing. SQL is never eligible.
// Only remove our own .partial after publishing the exact matching bytes.
export function publishArchive(dir, name, mode, previous) {
  if (!archiveNames.has(name) || !["hardlink", "reflink"].includes(mode)) throw new Error("Invalid archive reuse request");
  const target = join(dir, name);
  const partial = target + ".partial";
  const sha256 = fileDigest(partial);
  const bytes = lstatSync(partial).size;
  let method = "independent";
  if (previous?.archives?.[name]?.sha256 === sha256) {
    const source = join(previous.dir, name);
    try {
      const info = lstatSync(source);
      const readOnly = !(info.mode & 0o222);
      if (info.isFile() && readOnly && info.size === bytes && fileDigest(source) === sha256) {
        if (mode === "hardlink") linkSync(source, target);
        else copyFileSync(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE);
        method = mode;
      }
    } catch (error) {
      if (error.code === "EEXIST") throw error;
      // Preserve the new archive on cross-device or unsupported volumes.
    }
  }
  if (method === "independent") {
    chmodSync(partial, 0o400);
    renameSync(partial, target);
  } else {
    unlinkSync(partial);
  }
  return { bytes, sha256, method };
}

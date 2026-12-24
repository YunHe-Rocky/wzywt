import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileDigest } from "./compose-clean-test-data.mjs";

export function verifyBackup(dir) {
  const file = join(dir, "manifest.json");
  const info = lstatSync(file);
  if (!lstatSync(dir).isDirectory() || !info.isFile() || info.size > 65536) throw new Error("Unsafe backup manifest");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  if (manifest.complete !== true || !manifest.checksums) throw new Error("Incomplete backup or legacy backup without checksums");
  for (const name of ["database.sql", "media.tar.gz", "hero-assets.tar.gz"]) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    const expected = manifest.checksums[name];
    if (!stat.isFile() || !stat.size || stat.size !== expected?.bytes || fileDigest(path) !== expected.sha256) {
      throw new Error("Backup verification failed: " + name);
    }
  }
  return manifest;
}

import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream, createWriteStream, lstatSync, realpathSync } from "node:fs";
import { link, lstat, mkdir, opendir, statfs, unlink } from "node:fs/promises";
import { dirname, join, parse, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { assertContainerStorage } from "./compose-storage.mjs";

export function importCommand(options, root) {
  const args = ["run", "--rm", "--no-deps", "-T"];
  for (const [key, name] of [["from", "media"], ["avatars", "avatars"], ["heroes", "heroes"]]) {
    if (!options[key]) continue;
    const directory = resolve(root, options[key]);
    if (directory === parse(directory).root || !lstatSync(directory).isDirectory()
      || realpathSync(directory) !== directory || /[\r\n]/.test(directory)) {
      throw new Error("Use a real, non-root " + name + " directory, without symlinks");
    }
    args.push("--volume", directory + ":/import/" + name + ":ro");
  }
  return [...args, "--entrypoint", "node", "cron", "scripts/compose/import-local.mjs"];
}

async function info(path) {
  try {
    const entry = await lstat(path);
    if (entry.isSymbolicLink() || !(entry.isFile() || entry.isDirectory())) throw new Error("Unsafe storage entry: " + path);
    return entry;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { flags: constants.O_RDONLY | (constants.O_NOFOLLOW || 0) })) hash.update(chunk);
  return hash.digest("hex");
}

async function* walk(root, prefix = "", depth = 0) {
  if (depth > 4) throw new Error("Unexpected directory depth in " + root);
  const dir = await opendir(join(root, prefix));
  for await (const entry of dir) {
    if (/[\\:\x00-\x1f]/.test(entry.name)) throw new Error("Invalid import filename");
    const key = prefix ? prefix + "/" + entry.name : entry.name;
    const meta = await info(join(root, key));
    if (meta?.isDirectory()) yield* walk(root, key, depth + 1);
    else if (meta?.isFile() && meta.nlink === 1) yield { key, size: meta.size };
    else throw new Error("Missing or multiply linked file: " + key);
  }
}

async function targetPath(base, key, create) {
  let parent = base;
  if (!(await info(parent))?.isDirectory()) throw new Error("Missing volume: " + base);
  const parts = key.split("/");
  const filename = parts.pop();
  for (const part of parts) {
    parent = join(parent, part);
    const current = await info(parent);
    if (!current && create) await mkdir(parent, { mode: 0o700 });
    if (current && !current.isDirectory()) throw new Error("Expected a directory: " + parent);
  }
  return join(parent, filename);
}

async function copyVerified(source, destination, expected) {
  // Stage on the destination volume. link() publishes a complete object and
  // fails atomically on conflicts, including changes made after the preflight.
  const temp = join(dirname(destination), ".import-" + randomUUID());
  const output = createWriteStream(temp, { flags: "wx", mode: 0o600 });
  let created = false;
  output.once("open", () => { created = true; });
  try {
    await pipeline(createReadStream(source, { flags: constants.O_RDONLY | (constants.O_NOFOLLOW || 0) }), output);
    if (await digest(temp) !== expected) throw new Error("Copy checksum mismatch: " + destination);
    await link(temp, destination);
  } finally {
    if (created) await unlink(temp);
  }
}

export async function migrateFiles({ source, media, heroes, apply = false, reserve = 0 }) {
  if (!Number.isSafeInteger(reserve) || reserve < 0) throw new Error("Invalid free-space reserve");
  const legacy = join(source, "media");
  if (!(await info(legacy))?.isDirectory()) throw new Error("Missing source media directory");
  const separate = await info(join(source, "avatars"));
  if (separate && await info(join(legacy, "avatars"))) throw new Error("Choose one avatars source");
  const art = await info(join(source, "heroes"));
  const groups = [
    ...["post-videos", "match-screenshots"].map(name => [join(legacy, name), media, name + "/", /^\d{4}\/\d{2}\/[a-f0-9-]+\.[a-z0-9]+$/]),
    [join(separate ? source : legacy, "avatars"), media, "avatars/", /^\d+_\d+\.(jpg|png|webp)$/],
    ...(art ? ["images", "skins"].map(name => [join(source, "heroes", name), join(heroes, name), "", /^[\w./-]+\.(jpe?g|png|webp|avif)(?:\.source)?$/i]) : []),
  ];
  // Iterate twice, without retaining a manifest of every file or buffering a
  // video. A pre-existing conflict is detected before publishing any object.
  async function pass(write) {
    const summary = { files: 0, same: 0, bytes: 0, copied: 0 };
    const needed = new Map();
    for (const [directory, target, prefix, allowed] of groups) {
      const root = await info(directory);
      if (!root && !prefix) throw new Error("Missing hero directory: " + directory);
      if (!root) continue;
      if (!root.isDirectory()) throw new Error("Expected a directory: " + directory);
      for await (const { key, size } of walk(directory)) {
        if (!allowed.test(key) || !size) throw new Error("Unexpected or empty object: " + key);
        summary.files++;
        const path = join(directory, key);
        const out = await targetPath(target, prefix + key, write);
        const existing = await info(out);
        if (existing) {
          if (!existing.isFile() || existing.size !== size || await digest(out) !== await digest(path)) {
            throw new Error("Import conflict, original retained: " + out);
          }
          summary.same++;
        } else {
          summary.bytes += size;
          if (write) {
            await copyVerified(path, out, await digest(path));
            summary.copied++;
          } else {
            const device = (await lstat(target)).dev;
            const volume = needed.get(device) || { directory: target, bytes: 0 };
            volume.bytes += size;
            needed.set(device, volume);
          }
        }
      }
    }
    for (const { directory, bytes } of needed.values()) {
      const stats = await statfs(directory, { bigint: true });
      if (stats.bavail * stats.bsize < BigInt(bytes) + BigInt(reserve)) throw new Error("Insufficient free space for import and reserve");
    }
    if (!summary.files) throw new Error("No recognised media found. Point --from at MEDIA_STORAGE_DIR.");
    return summary;
  }
  const plan = await pass(false);
  if (!apply) return plan;
  const result = await pass(true);
  if (result.files !== plan.files || result.bytes !== plan.bytes || result.same !== plan.same) throw new Error("Source or destination changed during import, recheck with --dry-run");
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.env.STORAGE_MODE !== "volume") throw new Error("Local import requires named Docker volumes");
  assertContainerStorage();
  const mode = process.argv[2];
  if (!["--apply", "--dry-run"].includes(mode)) throw new Error("Missing import mode");
  const result = await migrateFiles({ source: "/import", media: "/app/data/media", heroes: "/app/public/heroes",
    apply: mode === "--apply", reserve: Number(process.env.MEDIA_MIN_FREE_BYTES || 2_147_483_648) });
  console.log("[import-local]", mode, result);
}

import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync, symlinkSync, unlinkSync, openSync, readSync, closeSync, readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const parts = ["images", "skins"];
function info(path) { try { return lstatSync(path); } catch (error) { if (error.code === "ENOENT") return null; throw error; } }
function within(path, parent) {
  const part = relative(parent, path);
  return part === "" || (!part.startsWith("..") && !isAbsolute(part));
}
function directories(base, path) {
  if (!within(path, base)) throw new Error("Hero storage path escapes the runtime directory");
  for (let current = path; ; current = dirname(current)) {
    const found = info(current);
    if (found && (!found.isDirectory() || found.isSymbolicLink())) throw new Error(`Hero storage directory must not be a symbolic link: ${current}`);
    if (current === base) break;
  }
}
function layout(baseValue, releaseValue) {
  const base = resolve(baseValue), shared = join(base, "shared", "heroes");
  directories(base, shared);
  const release = releaseValue && releaseValue !== "-" ? resolve(releaseValue) : null;
  if (release) {
    if (dirname(release) !== join(base, "releases")) throw new Error("Hero release must be a direct child of the runtime releases directory");
    directories(base, join(release, "public", "heroes"));
  }
  for (const part of parts) directories(base, join(shared, part));
  return { base, shared, release };
}
function linked(path, target) {
  const found = info(path);
  if (!found?.isSymbolicLink()) return false;
  if (!existsSync(target) || realpathSync(path) !== realpathSync(target)) throw new Error(`Hero cache link points outside its shared directory: ${path}`);
  return true;
}
function files(directory) {
  const result = [];
  if (!info(directory)) return result;
  const visit = path => {
    const found = lstatSync(path);
    if (found.isSymbolicLink()) throw new Error(`Hero cache contains a symbolic link: ${path}`);
    if (found.isDirectory()) for (const name of readdirSync(path)) visit(join(path, name));
    else if (found.isFile()) result.push(path);
    else throw new Error(`Hero cache contains a non-regular file: ${path}`);
  };
  visit(directory);
  return result;
}
function digest(path) {
  const fd = openSync(path, "r"), hash = createHash("sha256"), buffer = Buffer.alloc(1024 * 1024);
  try { for (;;) { const bytes = readSync(fd, buffer, 0, buffer.length, null); if (!bytes) break; hash.update(buffer.subarray(0, bytes)); } }
  finally { closeSync(fd); }
  return hash.digest("hex");
}
export function checkHeroStorage(baseValue, currentValue) {
  const { shared, release } = layout(baseValue, currentValue);
  if (!release) return;
  for (const part of parts) {
    if (!linked(join(release, "public", "heroes", part), join(shared, part))) {
      throw new Error("Existing release uses private hero caches; stop this project's Web and Cron, then run bash scripts/deploy.sh --prepare-hero-storage (with the same --env-file if used). No release was built or activated.");
    }
  }
}
function stopped(processes, release, names) {
  if (!Array.isArray(processes) || names.length !== 2 || names.some(name => !name)) throw new Error("Expected PM2 state and the project's Web/Cron names");
  for (const name of names) {
    const matches = processes.filter(row => row?.name === name);
    if (matches.length > 1) throw new Error(`Ambiguous PM2 writer: ${name}`);
    if (!matches.length) continue;
    const row = matches[0];
    if (row.pid !== 0 || row.pm2_env?.status !== "stopped") throw new Error(`Stop the project writer before preparing hero storage: ${name}`);
    if (!release || realpathSync(row.pm2_env.pm_cwd) !== realpathSync(release)) throw new Error(`PM2 writer belongs to another release: ${name}`);
  }
}
export function prepareHeroStorage(baseValue, currentValue, processes, names, { link = symlinkSync } = {}) {
  const { shared, release } = layout(baseValue, currentValue);
  stopped(processes, release, names);
  const changes = parts.map(part => {
    const target = join(shared, part), source = release ? join(release, "public", "heroes", part) : null;
    const isLinked = source && linked(source, target);
    const sourceFiles = source && !isLinked ? files(source) : [];
    files(target); // Reject nested links before copying or publishing anything.
    return { target, source, isLinked, sourceFiles, saved: null, published: false };
  });
  for (const change of changes) {
    mkdirSync(change.target, { recursive: true, mode: 0o750 });
    for (const source of change.sourceFiles) {
      const destination = join(change.target, relative(change.source, source));
      mkdirSync(dirname(destination), { recursive: true, mode: 0o750 });
      if (info(destination)) {
        if (!lstatSync(destination).isFile() || digest(source) !== digest(destination)) throw new Error(`Conflicting hero cache copies require manual review: ${source}`);
      } else copyFileSync(source, destination, constants.COPYFILE_EXCL);
    }
  }
  try {
    for (const change of changes) {
      if (!change.source || change.isLinked) continue;
      mkdirSync(dirname(change.source), { recursive: true, mode: 0o750 });
      if (info(change.source)) {
        change.saved = `${change.source}.before-shared-${randomUUID()}`;
        renameSync(change.source, change.saved);
      }
      link(change.target, change.source, process.platform === "win32" ? "junction" : "dir");
      change.published = true;
    }
  } catch (error) {
    const failures = [];
    for (const change of changes.toReversed()) {
      try {
        if (change.published) unlinkSync(change.source);
        if (change.saved) renameSync(change.saved, change.source);
      } catch (restoreError) { failures.push(restoreError.message); }
    }
    if (failures.length) throw new Error(`Hero link preparation failed; original directories are retained but manual link recovery is required: ${failures.join("; ")}`, { cause: error });
    throw error;
  }
  return changes.filter(change => change.saved).map(change => change.saved);
}
export function linkReleaseHeroStorage(baseValue, releaseValue) {
  const { shared, release } = layout(baseValue, releaseValue);
  if (!release) throw new Error("Release directory is required");
  for (const part of parts) {
    const source = join(release, "public", "heroes", part), target = join(shared, part);
    if (linked(source, target)) continue;
    if (info(source) && readdirSync(source).length) throw new Error(`Release includes a nonempty generated hero cache: ${source}`);
    mkdirSync(target, { recursive: true, mode: 0o750 });
    mkdirSync(dirname(source), { recursive: true, mode: 0o750 });
    if (info(source)) rmdirSync(source); // Only the verified empty new-release directory.
    symlinkSync(target, source, process.platform === "win32" ? "junction" : "dir");
  }
}
export function heroBackupRoot(project = process.cwd()) {
  const source = join(resolve(project), "public", "heroes");
  const images = realpathSync(join(source, "images")), skins = realpathSync(join(source, "skins"));
  if (dirname(images) !== dirname(skins) || images !== join(dirname(images), "images") || skins !== join(dirname(images), "skins")) throw new Error("Hero backup requires sibling images and skins directories");
  const root = dirname(images);
  files(images); files(skins);
  return root;
}
export function heroFileManifest(root) {
  return parts.flatMap(part => files(join(root, part)).map(path => ({ key: relative(root, path).replaceAll("\\", "/"), sha256: digest(path), size: lstatSync(path).size })));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [action, base, current, ...names] = process.argv.slice(2);
    if (action === "check" && base && current) checkHeroStorage(base, current);
    else if (action === "link" && base && current) linkReleaseHeroStorage(base, current);
    else if (action === "prepare" && base && current) {
      const saved = prepareHeroStorage(base, current, JSON.parse(readFileSync(0, "utf8")), names);
      console.log("[hero-storage] shared directories prepared; process states were not changed; retained originals: " + JSON.stringify(saved));
    } else if (action === "backup-root") console.log(heroBackupRoot(base));
    else throw new Error("Expected check|link|prepare BASE CURRENT, or backup-root PROJECT");
  } catch (error) { console.error("[hero-storage] " + error.message); process.exitCode = 1; }
}

import { accessSync, constants, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { posix, resolve, relative, isAbsolute, dirname } from "node:path";

function inside(path, parent) {
  const relative = posix.relative(parent, path);
  return relative === "" || (!relative.startsWith("../") && relative !== ".." && !posix.isAbsolute(relative));
}

function absoluteDirectory(value, name) {
  if (!posix.isAbsolute(value) || value.includes("$") || value.includes("\\")) {
    throw new Error(`${name} must be a plain absolute Linux path (no variable interpolation).`);
  }
  const path = posix.normalize(value);
  if (path === "/") throw new Error(`${name} cannot be the filesystem root.`);
  return path.replace(/\/$/, "");
}

// Backups written inside the build context must stay in directories excluded
// from both Git and Docker COPY. Existing destinations are never moved/deleted.
function assertPrivateBackupPath(backupPath, root, pathApi) {
  const within = (path, parent) => {
    const part = pathApi.relative(parent, path);
    return part === "" || (!part.startsWith("../") && !part.startsWith("..\\")
      && part !== ".." && !pathApi.isAbsolute(part));
  };
  const project = pathApi.resolve(root);
  const protectedDirectories = ["data/docker-backups", "data/cleanup-backups"]
    .map(part => pathApi.resolve(project, part));
  if (within(backupPath, project) && !protectedDirectories.some(directory => within(backupPath, directory))) {
    throw new Error("Private backup directory inside the project must be data/docker-backups or data/cleanup-backups (or their subdirectories); use a path outside the project otherwise, to keep backups out of Git and image builds.");
  }
  // Resolve any existing ancestor too: an allowed directory must not be a link
  // into an unprotected part of the source tree.
  if (pathApi === posix && process.platform !== "linux") return;
  const canonical = path => {
    let parent = path;
    while (!existsSync(parent)) {
      const next = pathApi.dirname(parent);
      if (next === parent) throw new Error("Private backup directory has no accessible filesystem ancestor");
      parent = next;
    }
    return pathApi.resolve(realpathSync(parent), pathApi.relative(parent, path));
  };
  const actualProject = canonical(project);
  const actualBackup = canonical(backupPath);
  if (within(actualBackup, actualProject)
    && !["data/docker-backups", "data/cleanup-backups"].some(part => within(actualBackup, pathApi.resolve(actualProject, part)))) {
    throw new Error("Private backup directory resolves into the project outside its ignored backup directories; keep backups out of Git and image builds.");
  }
}

export function resolveStorage(config = {}, root, { backupDir } = {}) {
  // A CLI backup destination is explicit; shell variables never redirect the
  // storage or backup paths chosen by the configuration file.
  const get = (key) => String(config[key] ?? "").trim();
  const mode = get("STORAGE_MODE") || "volume";
  if (!["volume", "rclone"].includes(mode)) throw new Error("STORAGE_MODE must be volume or rclone.");
  const mount = get("OSS_MOUNT_PATH");
  const data = get("OSS_DATA_PATH");
  if (mode === "volume" && (mount || data)) {
    throw new Error("Set STORAGE_MODE=rclone to use OSS_MOUNT_PATH / OSS_DATA_PATH.");
  }
  const mountPath = mode === "rclone" ? absoluteDirectory(mount, "OSS_MOUNT_PATH") : undefined;
  const dataPath = mode === "rclone" ? absoluteDirectory(data || `${mountPath}/wzywt`, "OSS_DATA_PATH") : undefined;
  if (dataPath && (!inside(dataPath, mountPath) || dataPath === mountPath)) {
    throw new Error("OSS_DATA_PATH must be a dedicated subdirectory of OSS_MOUNT_PATH.");
  }
  const backupValue = backupDir ?? (get("COMPOSE_BACKUP_DIR") || (dataPath ? `${dataPath}/backups` : "data/docker-backups"));
  if (backupValue.includes("$")) throw new Error("The backup path must not contain variable interpolation.");
  if (mode === "rclone" && backupDir === undefined && get("COMPOSE_BACKUP_DIR")) {
    absoluteDirectory(backupValue, "COMPOSE_BACKUP_DIR");
  }
  const backupPath = mode === "rclone" ? posix.resolve(root, backupValue) : resolve(root, backupValue);
  assertPrivateBackupPath(backupPath, root, mode === "rclone" ? posix : { resolve, relative, isAbsolute, dirname });
  // On the Linux deployment host, prevent backups from entering live media/cache
  // trees: otherwise the backup archive would include its own growing output.
  if (dataPath && ["media", "heroes"].some((part) => inside(backupPath, `${dataPath}/${part}`))) {
    throw new Error("The backup directory cannot be inside live media or hero storage.");
  }
  return { mode, mountPath, dataPath, backupPath, environment: {
    STORAGE_MODE: mode, OSS_MOUNT_PATH: mountPath || "", OSS_DATA_PATH: dataPath || "",
  } };
}

export function parseMountInfo(content) {
  const decode = (value) => value.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
  return content.trim().split("\n").filter(Boolean).map((line) => {
    const [fields, filesystem] = line.split(" - ");
    const mount = fields.split(" ");
    return { path: decode(mount[4]), type: filesystem?.split(" ")[0] };
  });
}

export function assertContainerStorage(mode = process.env.STORAGE_MODE || "volume",
  readMountInfo = () => readFileSync("/proc/self/mountinfo", "utf8")) {
  if (!["volume", "rclone"].includes(mode)) throw new Error("STORAGE_MODE must be volume or rclone.");
  const mounts = parseMountInfo(readMountInfo());
  for (const path of ["/app/data/media", "/app/public/heroes/images", "/app/public/heroes/skins"]) {
    const mount = mounts.findLast(mount => mount.path === path);
    if (!mount || (mode === "rclone" ? mount.type !== "fuse.rclone" : ["tmpfs", "ramfs"].includes(mount.type))) {
      throw new Error(`Expected ${mode === "rclone" ? "an active rclone bind mount" : "a persistent mount"} at ${path}; application startup was blocked.`);
    }
  }
}

export function assertRcloneMount(storage, {
  platform = process.platform, readMountInfo = () => readFileSync("/proc/self/mountinfo", "utf8"),
  canonical = realpathSync, exists = existsSync,
} = {}) {
  if (storage.mode !== "rclone") return;
  if (platform !== "linux") throw new Error("rclone storage must be managed on the Linux server where OSS is mounted.");
  const mounts = parseMountInfo(readMountInfo());
  const resolveExisting = (path) => {
    let parent = path;
    while (!exists(parent)) parent = posix.dirname(parent);
    return posix.resolve(canonical(parent), posix.relative(parent, path));
  };
  const mountPath = canonical(storage.mountPath);
  const mounted = mounts.findLast((mount) => mount.path === mountPath);
  if (!mounted || mounted.type !== "fuse.rclone") {
    throw new Error(`OSS_MOUNT_PATH is not an active fuse.rclone mount: ${storage.mountPath}. No local fallback is allowed.`);
  }
  const livePaths = [storage.dataPath, ...["media", "media/avatars", "heroes/images", "heroes/skins"].map(part => posix.join(storage.dataPath, part))];
  const canonicalPaths = livePaths.map(resolveExisting);
  const canonicalBackup = resolveExisting(storage.backupPath);
  if (canonicalPaths.slice(1).some(path => inside(canonicalBackup, path))) {
    throw new Error("The backup directory resolves inside live media or hero storage.");
  }
  for (const path of [...livePaths, storage.backupPath]) {
    const resolved = resolveExisting(path);
    // Explicit local backup overrides remain supported, but an OSS path must
    // never escape through a symlink or a nested mount into another filesystem.
    if (inside(path, storage.mountPath)) {
      const owner = mounts.filter((mount) => inside(resolved, mount.path))
        .sort((a, b) => b.path.length - a.path.length)[0];
      if (!inside(resolved, mountPath) || owner?.path !== mountPath) {
        throw new Error(`Storage path escapes the rclone mount: ${path}`);
      }
    }
  }
}

export function prepareStorage(storage) {
  assertRcloneMount(storage);
  if (storage.mode !== "rclone") return;
  for (const part of ["media", "heroes/images", "heroes/skins"]) {
    mkdirSync(posix.join(storage.dataPath, part), { recursive: true });
  }
  mkdirSync(storage.backupPath, { recursive: true, mode: 0o700 });
  for (const path of [storage.dataPath, storage.backupPath]) accessSync(path, constants.R_OK | constants.W_OK);
}

export function validateStorageModel(model, storage) {
  // Datastore activity remains on local named volumes in either storage mode.
  for (const [service, source, target] of [["mysql", "mysql-data", "/var/lib/mysql"], ["redis", "redis-data", "/data"]]) {
    if (service === "mysql" && !model.services?.mysql) continue;
    const volume = model.services?.[service]?.volumes?.find(item => item.target === target);
    if (volume?.type !== "volume" || volume.source !== source || Boolean(volume.read_only)) {
      throw new Error(`Incorrect persistent volume for ${service}: ${target}`);
    }
  }
  const paths = [
    ["media", "/app/data/media"],
    ["heroes/images", "/app/public/heroes/images"],
    ["heroes/skins", "/app/public/heroes/skins"],
  ];
  for (const service of ["web", "cron", "storage-init"]) {
    for (const [source, target] of paths) {
      const volume = model.services?.[service]?.volumes?.find((item) => item.target === target);
      const readOnly = service === "web" && source !== "media";
      // Compose 2.x omits false in normalized JSON. Short bind syntax resolves
      // to true, which must still fail this check.
      const createHostPath = volume?.bind?.create_host_path;
      if (storage.mode === "volume") {
        const namedVolume = { media: "media", "heroes/images": "hero-images", "heroes/skins": "hero-skins" }[source];
        if (volume?.type !== "volume" || volume.source !== namedVolume || Boolean(volume.read_only) !== readOnly) {
          throw new Error(`Incorrect persistent volume for ${service}: ${target}`);
        }
      } else if (volume?.type !== "bind" || volume.source !== posix.join(storage.dataPath, source)
        || Boolean(volume.read_only) !== readOnly || (createHostPath !== undefined && createHostPath !== false)) {
        throw new Error(`Incorrect OSS bind mount for ${service}: ${target}`);
      }
    }
  }
  if (storage.mode === "rclone" && (model.services["storage-init"].environment?.STORAGE_MANAGE_PERMISSIONS !== "0"
    || model.services["storage-init"].user !== "1000:1000")) {
    throw new Error("rclone storage-init must run as uid/gid 1000 without chmod/chown.");
  }
}

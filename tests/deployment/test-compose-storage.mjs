import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve, join } from "node:path";
import * as fs from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { applicationEnvironment } from "../../docker/runtime-env.mjs";
import { assertContainerStorage, assertRcloneMount, parseMountInfo, resolveStorage, validateStorageModel } from "../../scripts/compose/compose-storage.mjs";
import { initializeStorage } from "../../docker/init-storage.mjs";

const settings = { STORAGE_MODE: "rclone", OSS_MOUNT_PATH: "/mnt/oss" };
const mountInfo = "1 0 8:1 / / rw - ext4 /dev/sda rw\n2 1 0:2 / /mnt/oss rw - fuse.rclone oss:bucket rw\n";
const storage = () => resolveStorage(settings, "/srv/app", { environment: {} });
const mountOptions = { platform: "linux", readMountInfo: () => mountInfo, canonical: path => path, exists: () => true };

test("rclone derives data and backup paths, preserves literal paths and config/CLI priority", () => {
  const s = storage();
  assert.equal(s.dataPath, "/mnt/oss/wzywt");
  assert.equal(s.backupPath, "/mnt/oss/wzywt/backups");
  const overrides = resolveStorage({ ...settings, OSS_DATA_PATH: "/mnt/oss/project files", COMPOSE_BACKUP_DIR: "/mnt/oss/history" }, "/srv/app", {
    environment: { COMPOSE_BACKUP_DIR: "/mnt/oss/env-backups" }, backupDir: "/mnt/oss/cli-backups",
  });
  assert.equal(overrides.dataPath, "/mnt/oss/project files");
  assert.equal(overrides.backupPath, "/mnt/oss/cli-backups");
  assert.equal(resolveStorage({ ...settings, COMPOSE_BACKUP_DIR: "/mnt/oss/history" }, "/srv/app", {
    environment: { COMPOSE_BACKUP_DIR: "/unrelated/host" },
  }).backupPath, "/mnt/oss/history");
  assert.equal(resolveStorage({}, "/srv/app", { environment: {} }).backupPath, resolve("/srv/app", "data/docker-backups"));
});

test("storage refuses ambiguous modes, root/outside paths, interpolation and recursive backups", () => {
  for (const config of [{ STORAGE_MODE: "oss" }, { OSS_MOUNT_PATH: "/mnt/oss" },
    { ...settings, OSS_DATA_PATH: "/other" }, { ...settings, OSS_DATA_PATH: "/mnt/oss" },
    { STORAGE_MODE: "rclone", OSS_MOUNT_PATH: "/" }, { STORAGE_MODE: "rclone", OSS_MOUNT_PATH: "relative" },
    { ...settings, OSS_DATA_PATH: "${OSS_MOUNT_PATH}/data" },
    { ...settings, COMPOSE_BACKUP_DIR: "/mnt/oss/wzywt/media/backups" },
    { ...settings, COMPOSE_BACKUP_DIR: "/mnt/oss/wzywt/heroes/backups" }, { ...settings, STORAGE_MODE: "volume" }]) {
    assert.throws(() => resolveStorage(config, "/srv/app"));
  }
});

test("mount verification accepts only an actual rclone mount and decodes mountinfo paths", () => {
  assertRcloneMount(storage(), mountOptions);
  assert.throws(() => assertRcloneMount(storage(), { ...mountOptions, platform: "win32" }), /Linux/);
  assert.throws(() => assertRcloneMount(storage(), { ...mountOptions, readMountInfo: () => mountInfo.split("\n")[0] }), /No local fallback/);
  assert.throws(() => assertRcloneMount(storage(), { ...mountOptions, readMountInfo: () => mountInfo.replace("fuse.rclone", "ext4") }), /No local fallback/);
  assert.equal(parseMountInfo("2 1 0:2 / /mnt/cloud\\040files rw - fuse.rclone oss:bucket rw")[0].path, "/mnt/cloud files");
});

test("mount verification rejects symlink escapes and nested local mounts", () => {
  assert.throws(() => assertRcloneMount(storage(), { ...mountOptions,
    canonical: path => path === "/mnt/oss/wzywt" ? "/srv/local" : path }), /escapes/);
  assert.throws(() => assertRcloneMount(storage(), { ...mountOptions,
    readMountInfo: () => mountInfo + "3 2 8:1 / /mnt/oss/wzywt rw - ext4 /dev/sda rw\n" }), /escapes/);
  assert.throws(() => assertRcloneMount(storage(), { ...mountOptions,
    canonical: path => path === "/mnt/oss/wzywt/media" ? "/srv/local" : path }), /escapes/);
  assert.throws(() => assertRcloneMount(storage(), { ...mountOptions,
    canonical: path => path === "/mnt/oss/wzywt/backups" ? "/mnt/oss/wzywt/media/history" : path }), /resolves inside/);
});

test("container restart refuses local fallback when the host starts before rclone", () => {
  const mounts = ["/app/data/media", "/app/public/heroes/images", "/app/public/heroes/skins"].map((path, index) =>
    `${index + 2} 1 0:2 / ${path} rw - fuse.rclone oss:bucket rw`).join("\n");
  assertContainerStorage("rclone", () => mounts);
  assert.throws(() => assertContainerStorage("rclone", () => mounts.replace("fuse.rclone", "ext4")), /startup was blocked/);
  assert.throws(() => assertContainerStorage("rclone", () => ""), /startup was blocked/);
  assertContainerStorage("volume", () => mounts.replaceAll("fuse.rclone", "ext4"));
  assert.throws(() => assertContainerStorage("volume", () => ""), /persistent mount/);
  assert.throws(() => assertContainerStorage("volume", () => mounts.replaceAll("fuse.rclone", "tmpfs")), /persistent mount/);
  assert.throws(() => assertContainerStorage("volume", () => mounts.split("\n").slice(0, -1).join("\n")), /persistent mount/);
});

test("OSS model keeps Web cache read-only, shares paths and disables automatic host creation", () => {
  const s = storage();
  const model = { services: { redis: { volumes: [{ type: "volume", source: "redis-data", target: "/data" }] },
    mysql: { volumes: [{ type: "volume", source: "mysql-data", target: "/var/lib/mysql" }] } } };
  for (const service of ["web", "cron", "storage-init"]) {
    model.services[service] = { user: "1000:1000", environment: { STORAGE_MANAGE_PERMISSIONS: "0" }, volumes:
      [["media", "/app/data/media"], ["heroes/images", "/app/public/heroes/images"], ["heroes/skins", "/app/public/heroes/skins"]].map(([part, target]) => ({
        type: "bind", source: `${s.dataPath}/${part}`, target, read_only: service === "web" && part !== "media", bind: { create_host_path: false },
      })) };
  }
  validateStorageModel(model, s);
  // Compose 2.x JSON omits zero-valued false, then may omit the empty bind object.
  for (const service of ["web", "cron", "storage-init"]) for (const volume of model.services[service].volumes) delete volume.bind.create_host_path;
  validateStorageModel(model, s);
  for (const service of ["web", "cron", "storage-init"]) for (const volume of model.services[service].volumes) delete volume.bind;
  validateStorageModel(model, s);
  for (const value of [true, "false", 1]) {
    model.services.cron.volumes[0].bind = { create_host_path: value };
    assert.throws(() => validateStorageModel(model, s), /Incorrect OSS bind/);
  }
});

function fakeIo({ renameFailure = false } = {}) {
  const files = new Map();
  const calls = [];
  return { calls, files, io: {
    async mkdir(path) { calls.push(["mkdir", path]); },
    async chown(path) { calls.push(["chown", path]); },
    async chmod(path) { calls.push(["chmod", path]); },
    async writeFile(path, content) { calls.push(["write", path]); files.set(path, content); },
    async rename(from, to) { if (renameFailure) throw new Error("rename denied"); files.set(to, files.get(from)); files.delete(from); },
    async readFile(path) { return files.get(path); },
    async unlink(path) { files.delete(path); },
  } };
}

test("rclone initialization skips ownership changes and probes actual write/rename/read", async () => {
  const f = fakeIo();
  await initializeStorage({ managePermissions: "0", io: f.io, dropPrivileges: () => assert.fail("Already runs as uid 1000") });
  assert.equal(f.calls.filter(([call]) => call === "write").length, 4);
  assert.ok(!f.calls.some(([call]) => ["chown", "chmod"].includes(call)));
  assert.equal(f.files.size, 0);
});

test("volume initialization probes only after dropping privileges; failed probes are cleaned up", async () => {
  const f = fakeIo();
  await initializeStorage({ managePermissions: "1", io: f.io, dropPrivileges: () => f.calls.push(["drop"]) });
  assert.ok(f.calls.findIndex(([call]) => call === "drop") < f.calls.findIndex(([call]) => call === "write"));
  const failed = fakeIo({ renameFailure: true });
  await assert.rejects(initializeStorage({ managePermissions: "0", io: failed.io }), /rename denied/);
  assert.equal(failed.files.size, 0);
});


test("empty storage is avatar-ready before the first upload and repeated initialization preserves files", async () => {
  for (const managePermissions of ["0", "1"]) {
    const root = await fs.mkdtemp(join(tmpdir(), "wzywt-storage-first-start-"));
    const mounted = path => {
      assert.ok(path.startsWith("/app/"));
      return resolve(root, path.slice("/app/".length));
    };
    const avatarDirectory = mounted(applicationEnvironment({}).AVATAR_DIR);
    let dropped = managePermissions === "0";
    const io = {
      mkdir: (path, options) => fs.mkdir(mounted(path), options),
      chown: async (path, uid, gid) => {
        assert.equal(managePermissions, "1");
        assert.equal(uid, 1000); assert.equal(gid, 1000);
        assert.ok((await fs.stat(mounted(path))).isDirectory());
      },
      chmod: (path, mode) => fs.chmod(mounted(path), mode),
      writeFile: (path, data, options) => {
        assert.equal(dropped, true, "probes must use application-user privileges");
        return fs.writeFile(mounted(path), data, options);
      },
      rename: (source, target) => fs.rename(mounted(source), mounted(target)),
      readFile: (path, encoding) => fs.readFile(mounted(path), encoding),
      unlink: path => fs.unlink(mounted(path)),
    };
    try {
      await assert.rejects(fs.stat(avatarDirectory), { code: "ENOENT" });
      await initializeStorage({ managePermissions, io, dropPrivileges: () => { dropped = true; } });
      assert.ok((await fs.stat(avatarDirectory)).isDirectory());
      await fs.access(avatarDirectory, constants.R_OK | constants.W_OK);
      assert.deepEqual(await fs.readdir(avatarDirectory), [], "initialization must remove its probes");
      const avatar = join(avatarDirectory, "1_2.png");
      await fs.writeFile(avatar, "existing user avatar");
      await initializeStorage({ managePermissions, io, dropPrivileges: () => { dropped = true; } });
      assert.equal(await fs.readFile(avatar, "utf8"), "existing user avatar");
      assert.deepEqual(await fs.readdir(avatarDirectory), ["1_2.png"]);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
});


test("named-volume models keep all durable data shared and reject missing, anonymous or writable Web image mounts", () => {
  const model = { services: {} };
  for (const service of ["web", "cron", "storage-init"]) {
    model.services[service] = { volumes: [
      ["media", "/app/data/media"], ["hero-images", "/app/public/heroes/images"], ["hero-skins", "/app/public/heroes/skins"],
    ].map(([source, target]) => ({ type: "volume", source, target, read_only: service === "web" && source !== "media" })) };
  }
  model.services.mysql = { volumes: [{ type: "volume", source: "mysql-data", target: "/var/lib/mysql" }] };
  model.services.redis = { volumes: [{ type: "volume", source: "redis-data", target: "/data" }] };
  validateStorageModel(model, { mode: "volume" });
  for (const [service, index, mutate] of [
    ["web", 0, volume => delete volume.source],
    ["web", 1, volume => { volume.read_only = false; }],
    ["cron", 0, volume => { volume.source = "unshared-media"; }],
    ["storage-init", 2, volume => { volume.read_only = true; }],
    ["mysql", 0, volume => { volume.type = "bind"; }],
    ["redis", 0, volume => { volume.read_only = true; }],
  ]) {
    const invalid = structuredClone(model);
    mutate(invalid.services[service].volumes[index]);
    assert.throws(() => validateStorageModel(invalid, { mode: "volume" }), /Incorrect persistent volume/);
  }
  const missing = structuredClone(model);
  missing.services.cron.volumes.pop();
  assert.throws(() => validateStorageModel(missing, { mode: "volume" }), /Incorrect persistent volume/);
  delete model.services.mysql;
  validateStorageModel(model, { mode: "volume" });
});

test("private backup paths stay outside source or inside ignored backup directories", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "wzywt-private-backup-"));
  try {
    for (const path of ["data/docker-backups", "data/cleanup-backups/manual batch"]) {
      assert.equal(resolveStorage({ COMPOSE_BACKUP_DIR: path }, root).backupPath, resolve(root, path));
    }
    const external = resolve(root, "..", "private-backup-sibling");
    assert.equal(resolveStorage({ COMPOSE_BACKUP_DIR: external }, root).backupPath, external);
    for (const path of ["private backups", ".cache/backups", "data/media", ".", "data/docker-backups/../../src"]) {
      assert.throws(() => resolveStorage({ COMPOSE_BACKUP_DIR: path }, root), /keep backups out of Git and image/);
      assert.throws(() => resolveStorage({}, root, { backupDir: path }), /keep backups out of Git and image/);
    }
    await fs.mkdir(join(root, "data"));
    await fs.mkdir(join(root, "source"));
    await fs.symlink(join(root, "source"), join(root, "data/docker-backups"), "junction");
    assert.throws(() => resolveStorage({}, root), /resolves into the project/);
    assert.deepEqual(await fs.readdir(join(root, "source")), [], "validation must not create or move backups");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

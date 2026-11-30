import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync, realpathSync, existsSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkHeroStorage, prepareHeroStorage, linkReleaseHeroStorage, heroBackupRoot, heroFileManifest } from "../../scripts/deployment/hero-storage.mjs";

function fixture(run) {
  const base = mkdtempSync(join(tmpdir(), "wzywt-hero-release-"));
  const old = join(base, "releases", "old"), next = join(base, "releases", "next");
  const cache = join(old, "public", "heroes");
  for (const path of [join(cache, "images"), join(cache, "skins", "123"), next]) mkdirSync(path, { recursive: true });
  writeFileSync(join(cache, "images", "123.jpg"), "original image");
  writeFileSync(join(cache, "images", "123.jpg.source"), "original source URL");
  writeFileSync(join(cache, "skins", "123", "1.jpg"), "skin image");
  const names = ["project-web", "project-cron"];
  const state = names.map(name => ({ name, pid: 0, pm2_env: { status: "stopped", pm_cwd: old } }));
  try { run({ base, old, next, cache, names, state }); }
  finally { rmSync(base, { recursive: true, force: true }); }
}
const link = (target, path) => symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");

test("legacy caches require explicit preparation; stopped writers migrate without losing originals and releases share new files", () => fixture(f => {
  assert.throws(() => checkHeroStorage(f.base, f.old), /--prepare-hero-storage/);
  assert.equal(existsSync(join(f.base, "shared")), false);
  const previousState = JSON.stringify(f.state);
  const saved = prepareHeroStorage(f.base, f.old, f.state, f.names);
  assert.equal(saved.length, 2);
  assert.equal(JSON.stringify(f.state), previousState, "migration never starts or stops PM2 processes");
  assert.equal(readFileSync(join(saved.find(path => path.includes("images.before")), "123.jpg"), "utf8"), "original image");
  assert.equal(readFileSync(join(f.cache, "images", "123.jpg.source"), "utf8"), "original source URL");
  checkHeroStorage(f.base, f.old);
  linkReleaseHeroStorage(f.base, f.next);
  writeFileSync(join(f.cache, "images", "456.jpg"), "after migration");
  assert.equal(readFileSync(join(f.next, "public/heroes/images/456.jpg"), "utf8"), "after migration");
  assert.deepEqual(prepareHeroStorage(f.base, f.old, f.state, f.names), [], "repeated preparation is harmless");
  const backupRoot = heroBackupRoot(f.next);
  assert.equal(backupRoot, realpathSync(join(f.base, "shared/heroes")));
  const manifest = heroFileManifest(backupRoot);
  assert.equal(manifest.length, 4);
  assert.ok(manifest.some(file => file.key === "images/123.jpg.source" && /^[a-f0-9]{64}$/.test(file.sha256)));
}));

test("first deployment links empty persistent storage without an old release", () => fixture(f => {
  checkHeroStorage(f.base, "-");
  linkReleaseHeroStorage(f.base, f.next);
  assert.equal(realpathSync(join(f.next, "public/heroes/skins")), realpathSync(join(f.base, "shared/heroes/skins")));
  assert.deepEqual(readdirSync(join(f.base, "shared/heroes/skins")), []);
}));

test("preparation rejects either running writer, stale PIDs, wrong owners and ambiguous PM2 names before changing files", () => fixture(f => {
  for (const index of [0, 1]) for (const mutate of [
    row => { row.pm2_env.status = "online"; row.pid = 123; },
    row => { row.pid = 123; },
    row => { row.pm2_env.pm_cwd = f.next; },
  ]) {
    const state = structuredClone(f.state); mutate(state[index]);
    assert.throws(() => prepareHeroStorage(f.base, f.old, state, f.names), /writer/);
    assert.equal(existsSync(join(f.base, "shared")), false);
  }
  assert.throws(() => prepareHeroStorage(f.base, f.old, [...f.state, f.state[0]], f.names), /Ambiguous/);
}));

test("partial link publication failure restores every old directory and retains copies for retry", () => fixture(f => {
  let calls = 0;
  assert.throws(() => prepareHeroStorage(f.base, f.old, f.state, f.names, { link: (target, path) => {
    if (++calls === 2) throw new Error("fixture link failure");
    link(target, path);
  } }), /fixture link failure/);
  for (const part of ["images", "skins"]) assert.equal(lstatSync(join(f.cache, part)).isSymbolicLink(), false);
  assert.equal(readFileSync(join(f.cache, "images/123.jpg"), "utf8"), "original image");
  assert.ok(!readdirSync(f.cache).some(name => name.includes("before-shared")));
  assert.equal(prepareHeroStorage(f.base, f.old, f.state, f.names).length, 2);
}));

test("migration refuses conflicting copies and unexpected links without deleting either copy", () => fixture(f => {
  const shared = join(f.base, "shared/heroes/images");
  mkdirSync(shared, { recursive: true });
  writeFileSync(join(shared, "123.jpg"), "different image");
  assert.throws(() => prepareHeroStorage(f.base, f.old, f.state, f.names), /Conflicting/);
  assert.equal(readFileSync(join(shared, "123.jpg"), "utf8"), "different image");
  assert.equal(readFileSync(join(f.cache, "images/123.jpg"), "utf8"), "original image");
  link(f.next, join(f.cache, "skins", "escape"));
  assert.throws(() => prepareHeroStorage(f.base, f.old, f.state, f.names), /symbolic link/);
  assert.throws(() => linkReleaseHeroStorage(f.base, join(f.base, "outside")), /direct child/);
}));

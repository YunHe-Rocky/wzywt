import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { migrateFiles } from "../../scripts/compose/import-local.mjs";
import { parseArguments } from "../../scripts/compose.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "import-wzywt-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source"), media = join(root, "volume"), heroes = join(root, "art");
  for (const dir of ["source/media/post-videos/2026/12", "source/media/match-screenshots/2026/09", "source/avatars",
    "source/heroes/images", "source/heroes/skins", "volume", "art/images", "art/skins"]) await mkdir(join(root, dir), { recursive: true });
  const key = "post-videos/2026/12/ab-12.mp4";
  const video = join(source, "media", key);
  await writeFile(video, Buffer.alloc(4 * 1024 * 1024, 7));
  await writeFile(join(source, "media/match-screenshots/2026/09/ba-12.png"), "screen");
  await writeFile(join(source, "avatars/45_123.webp"), "avatar");
  await writeFile(join(source, "heroes/images/123.jpg"), "image");
  await writeFile(join(source, "heroes/skins/123-1.jpg"), "skin");
  return { source, media, heroes, video, key };
}

test("preview leaves target empty, verifies all content and a repeat copies nothing", async t => {
  const f = await fixture(t);
  assert.equal((await migrateFiles(f)).files, 5);
  assert.deepEqual(await readdir(f.media), []);
  const result = await migrateFiles({ ...f, apply: true });
  assert.equal(result.copied, 5);
  assert.deepEqual(await readFile(f.video), await readFile(join(f.media, f.key)));
  assert.equal(await readFile(join(f.media, "avatars/45_123.webp"), "utf8"), "avatar");
  assert.equal(await readFile(join(f.heroes, "skins/123-1.jpg"), "utf8"), "skin");
  assert.deepEqual(await migrateFiles({ ...f, apply: true }), { files: 5, same: 5, bytes: 0, copied: 0 });
});

test("same-size conflict aborts the whole preflight and retains both copies", async t => {
  const f = await fixture(t);
  const path = join(f.heroes, "skins/123-1.jpg");
  await writeFile(path, "xxxx");
  await assert.rejects(migrateFiles({ ...f, apply: true }), /conflict/);
  assert.deepEqual(await readdir(f.media), []);
  assert.equal(await readFile(path, "utf8"), "xxxx");
});

test("link, duplicate avatar sources, incomplete staging and disk reserve fail closed", async t => {
  const f = await fixture(t);
  await assert.rejects(migrateFiles({ ...f, apply: true, reserve: Number.MAX_SAFE_INTEGER }), /space/);
  const path = join(f.source, "media/avatars");
  await mkdir(path);
  await assert.rejects(migrateFiles(f), /one avatars/);
  await rm(path, { recursive: true });
  await writeFile(f.video + ".tmp-upload", "partial");
  await assert.rejects(migrateFiles(f), /Unexpected/);
  await rm(f.video + ".tmp-upload");
  await symlink(f.source, join(f.media, "post-videos"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(migrateFiles({ ...f, apply: true }), /Unsafe/);
});

test("import requires an explicit source and mode cannot be ambiguous", () => {
  assert.throws(() => parseArguments(["import-local", "--apply"]), /--from/);
  assert.throws(() => parseArguments(["import-local", "--from", "x", "--dry-run", "--apply"]), /one cleanup/);
  assert.throws(() => parseArguments(["import-local", "--from", "x", "--from", "y"]), /one source/);
});

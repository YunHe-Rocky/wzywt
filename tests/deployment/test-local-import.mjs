import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { auditMedia } from "../../scripts/maintenance/media-audit.mjs";
import { migrateFiles } from "../../scripts/compose/import-local.mjs";
import { inspectDump, requireEmptyTarget, restoreDump } from "../../scripts/compose/sql-import.mjs";
import { withComposeInput } from "../../scripts/compose/compose-config.mjs";
import { existsSync, readFileSync } from "node:fs";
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

test("verification pages through live records and distinguishes missing, unsafe, mismatched and empty objects", async t => {
  const f = await fixture(t);
  await migrateFiles({ ...f, apply: true });
  const avatarRoot = join(f.media, "avatars");
  const bytes = await readFile(f.video);
  const key = f.key;
  const video = { authorId: 7, videoStorageKey: key, size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"), createdAt: new Date() };
  const cursors = [];
  const prisma = {
    matchScreenshot: { findMany: () => [] },
    combatPost: { findMany: ({ where }) => {
      assert.deepEqual(where.status, { not: "deleted" });
      return [{ id: 1, ...video }, { ...video, id: 2, sha256: "f".repeat(64) }, { ...video, id: 3, size: bytes.length - 1 }];
    } },
    user: { findMany: ({ where, take }) => {
      assert.equal(take, 128);
      cursors.push(where.id?.gt);
      if (!where.id) return Array.from({ length: take }, (_,i) => ({ id: 1 + i, avatar: "45_123.webp" }));
      return [{ id: 129, avatar: "1_2.jpg" }, { id: 130, avatar: "../45_123.webp" }, { id: 131, avatar: "3_4.jpg" }];
    } },
  };
  await writeFile(join(avatarRoot, "3_4.jpg"), "");
  const errors = [];
  const result = await auditMedia({ prisma, mediaRoot: f.media, avatarRoot, visit: row => { if (!row.ok) errors.push(row.problem); } });
  assert.equal(result.total, 134);
  assert.equal(result.failures, 5);
  assert.deepEqual(cursors, [undefined, 128]);
  assert.deepEqual(errors, ["SHA256_MISMATCH", "SIZE_MISMATCH", "MISSING", "INVALID_KEY", "EMPTY"]);
});

test("crawler image source sidecars migrate with their images", async t => {
  const f = await fixture(t);
  const sidecar = "images/123.jpg.source";
  await writeFile(join(f.source, "heroes", sidecar), "https://example.invalid/hero.jpg");
  assert.equal((await migrateFiles({ ...f, apply: true })).copied, 6);
  assert.equal(await readFile(join(f.heroes, sidecar), "utf8"), "https://example.invalid/hero.jpg");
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

test("incomplete, multi-schema, changed and external SQL targets fail before execution", async t => {
  const { source } = await fixture(t);
  const path = join(source, "native.sql");
  for (const body of ["", "-- MySQL dump 10.13\n", "-- MySQL dump 10.13\nUSE old;\n-- Dump completed on 2026-01-01\n"]) {
    await writeFile(path, body);
    assert.throws(() => inspectDump(source, "native.sql"), /requires/);
  }
  const header = "-- MySQL dump 10.13\n-- Dump completed on 2026-01-01 03:00:00\n";
  await writeFile(path, header);
  const dump = inspectDump(source, "native.sql");
  await writeFile(path, header.replace("03:", "02:"));
  const unexpected = () => { throw new Error("must not run"); };
  assert.throws(() => restoreDump(unexpected, dump, "one-off"), /changed/);
  assert.throws(() => requireEmptyTarget(unexpected, { MYSQL_HOST: "host-machine" }), /limited/);
  let modelPath;
  assert.throws(() => withComposeInput(["compose", "-f", "-", "run"], { input: "fixture", inputFile: path }, (args, options) => {
    modelPath = args[2];
    assert.equal(options.input, undefined);
    assert.equal(options.inputFile, path);
    assert.equal(readFileSync(modelPath, "utf8"), "fixture");
    throw new Error("disconnected");
  }, { platform: "linux", temporaryRoot: source }), /disconnected/);
  assert.equal(existsSync(modelPath), false);
});

test("import requires an explicit source and mode cannot be ambiguous", () => {
  assert.throws(() => parseArguments(["import-local", "--apply"]), /--from/);
  assert.throws(() => parseArguments(["import-local", "--from", "x", "--dry-run", "--apply"]), /one cleanup/);
  assert.throws(() => parseArguments(["import-local", "--from", "x", "--from", "y"]), /one source/);
});

import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { parse, resolve } from "node:path";

const mediaKey = /^(match-screenshots|post-videos)\/\d{4}\/\d{2}\/[a-f0-9-]+\.[a-z0-9]+$/;
const avatarKey = /^\d+_\d+\.(jpg|png|webp)$/;

async function inspect(root, key, pattern, expectedSize, expectedSha256) {
  if (typeof key !== "string" || !pattern.test(key)) return { ok: false, problem: "INVALID_KEY" };
  try {
    const path = resolve(root, ...key.split("/"));
    const info = await lstat(path);
    if (!info.isFile() || await realpath(path) !== path) return { ok: false, problem: "NOT_A_FILE" };
    if (!info.size) return { ok: false, problem: "EMPTY" };
    const hash = createHash("sha256");
    const stream = createReadStream(path, { flags: constants.O_RDONLY | (constants.O_NOFOLLOW || 0) });
    let size = 0;
    for await (const chunk of stream) { size += chunk.length; hash.update(chunk); }
    const sha256 = hash.digest("hex");
    const details = { actualSize: size, actualSha256: sha256 };
    if (size !== info.size || (expectedSize !== null && size !== expectedSize)) {
      return { ok: false, problem: "SIZE_MISMATCH", ...details };
    }
    if (expectedSha256 !== null && sha256 !== expectedSha256) {
      return { ok: false, problem: "SHA256_MISMATCH", ...details };
    }
    return { ok: true, size, sha256 };
  } catch (error) {
    if (error.code === "ENOENT") return { ok: false, problem: "MISSING" };
    throw error;
  }
}

async function storageRoot(path) {
  let root;
  try { root = await realpath(path); }
  catch (error) { if (error.code !== "ENOENT") throw error; root = resolve(path); }
  if (root === parse(root).root) throw new Error("Storage cannot be a filesystem root");
  return root;
}

async function* rows(model, where, select) {
  let after;
  for (;;) {
    const page = await model.findMany({
      where: { ...where, ...(after !== undefined && { id: { gt: after } }) },
      orderBy: { id: "asc" }, select, take: 128,
    });
    for (const item of page) yield item;
    if (page.length < 128) return;
    after = page.at(-1).id;
  }
}

// Check a fixed number of rows at a time and stream one file per iteration.
// Docker verification never materializes the full native backup manifest.
export async function auditMedia({ prisma, mediaRoot, avatarRoot, visit = () => {} }) {
  const media = await storageRoot(mediaRoot), avatars = await storageRoot(avatarRoot);
  const counts = { screenshots: 0, videos: 0, avatars: 0 };
  let failures = 0, total = 0;
  const check = async (item, kind, ownerId, storageKey) => {
    const avatar = kind === "avatar";
    const expectedSize = avatar ? null : item.size;
    const expectedSha256 = avatar ? null : item.sha256;
    const result = await inspect(avatar ? avatars : media, storageKey, avatar ? avatarKey : mediaKey, expectedSize, expectedSha256);
    if (!result.ok) failures++;
    total++;
    await visit({ kind, recordId: item.id, ownerId, storageKey, expectedSize, expectedSha256,
      ...(!avatar && { createdAt: item.createdAt.toISOString() }), ...result });
  };
  const fields = { id: true, size: true, sha256: true, createdAt: true };
  for await (const row of rows(prisma.matchScreenshot, {}, { ...fields, storageKey: true, uploadedById: true })) {
    counts.screenshots++;
    await check(row, "match-screenshot", row.uploadedById, row.storageKey);
  }
  for await (const row of rows(prisma.combatPost, { status: { not: "deleted" } }, { ...fields, videoStorageKey: true, authorId: true })) {
    counts.videos++;
    await check(row, "combat-video", row.authorId, row.videoStorageKey);
  }
  for await (const row of rows(prisma.user, { avatar: { not: null } }, { id: true, avatar: true })) {
    counts.avatars++;
    await check(row, "avatar", row.id, row.avatar);
  }
  return { total, failures, counts };
}

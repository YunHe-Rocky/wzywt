import { randomInt } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { normalizeGameProfile } from "@/features/profile/model";
import { prisma } from "@/lib/db";
import { ServiceError } from "@/lib/service-error";
import { detectAvatarImageType, MAX_AVATAR_SIZE } from "./avatar";
import { ensureAvatarDirectory } from "./avatar-storage";

export async function saveProfile(userId: number, body: Record<string, unknown>) {
  let data;
  try {
    data = normalizeGameProfile({ gameNickname: body.gameNickname, gameId: body.gameId });
  } catch {
    throw new ServiceError("VALIDATION_ERROR", "游戏昵称和 ID 应为文本，长度分别不能超过 32 和 64 字");
  }
  const result = await prisma.user.updateMany({
    where: { id: userId, deletedAt: null, isTemporary: false, banned: false }, data,
  });
  if (result.count !== 1) throw new ServiceError("CONFLICT", "账户状态已改变，请重新登录");
  return data;
}

let decoding = 0;

export async function prepareAvatar(form: FormData) {
  const files = form.getAll("avatar");
  const file = files[0];
  if (files.length !== 1 || typeof file === "string" || [...form.keys()].some(key => key !== "avatar")) {
    throw new ServiceError("VALIDATION_ERROR", "请选择一张头像图片");
  }
  if (!file.size || file.size > MAX_AVATAR_SIZE) throw new ServiceError("VALIDATION_ERROR", "图片不能为空且不能超过 2 MB");
  if (decoding >= 2) throw new ServiceError("SERVICE_UNAVAILABLE", "正在处理其他图片，请稍后重试", { retryAfterSeconds: 2 });
  decoding++;
  try {
    const bytes = Buffer.from(await file.arrayBuffer());
    if (detectAvatarImageType(bytes)?.mime !== file.type) throw new ServiceError("VALIDATION_ERROR", "仅支持 JPG、PNG 或 WebP 图片");
    const { default: sharp } = await import("sharp");
    try {
      const image = sharp(bytes, { limitInputPixels: 12_582_912, failOn: "warning", sequentialRead: true });
      const info = await image.metadata();
      if ((info.pages ?? 1) !== 1 || !["jpeg", "png", "webp"].includes(info.format)) throw new Error("Invalid image");
      // Re-encode the pixels, dropping EXIF (including GPS), trailing bytes
      // and oversized originals. Historical JPG/PNG/WebP filenames stay valid.
      return await image.autoOrient().resize(512, 512, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 88, effort: 3 }).toBuffer();
    } catch {
      throw new ServiceError("VALIDATION_ERROR", "请上传完整的静态图片，像素数不超过 1258 万");
    }
  } finally {
    decoding--;
  }
}

export async function saveAvatar(userId: number, form: FormData) {
  const current = await prisma.user.findUnique({
    where: { id: userId, deletedAt: null, isTemporary: false, banned: false }, select: { avatar: true, sessionVersion: true },
  });
  if (!current) throw new ServiceError("CONFLICT", "账户状态已改变，请重新登录");
  const bytes = await prepareAvatar(form);
  const directory = await ensureAvatarDirectory();
  const avatar = String(userId) + "_" + Date.now() + randomInt(100000, 1000000) + ".webp";
  const path = join(directory, avatar);
  const handle = await open(path, "wx", 0o640);
  try {
    try { await handle.writeFile(bytes); } finally { await handle.close(); }
  } catch (error) {
    await unlink(path).catch(() => {});
    throw error;
  }
  let updated;
  try {
    updated = await prisma.user.updateMany({
      where: { id: userId, ...current, deletedAt: null, banned: false, isTemporary: false },
      data: { avatar },
    });
  } catch (error) {
    // A dropped connection may hide a committed write. Keep the file
    // unless the database confirms it is unreferenced.
    const owner = await prisma.user.findUnique({ where: { id: userId }, select: { avatar: true } }).catch(() => undefined);
    if (owner !== undefined && owner?.avatar !== avatar) await unlink(path).catch(() => {});
    throw error;
  }
  if (updated.count !== 1) {
    await unlink(path).catch(() => {});
    throw new ServiceError("CONFLICT", "头像已在其他页面更新，请刷新后重试");
  }
  const previous = current.avatar;
  if (previous?.startsWith(userId + "_") && /^\d+_\d+\.(?:jpg|png|webp)$/.test(previous)) {
    await unlink(join(directory, previous)).catch(() => {});
  }
  return { avatar };
}

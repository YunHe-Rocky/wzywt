import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { prisma } from "@/lib/db";
import { ServiceError } from "@/lib/service-error";
import { MAX_AVATAR_SIZE, detectAvatarImageType } from "./avatar";
import { getAvatarDirectory } from "./avatar-storage";

const missing = () => new ServiceError("NOT_FOUND", "头像不存在");

export async function readCurrentAvatar(filename: string) {
  const parsed = /^([1-9]\d{0,9})_\d{1,32}\.(jpg|png|webp)$/.exec(filename);
  if (!parsed || Number(parsed[1]) > 2_147_483_647) {
    throw new ServiceError("VALIDATION_ERROR", "非法文件名");
  }
  const owner = await prisma.user.findUnique({
    where: { id: Number(parsed[1]), deletedAt: null, isTemporary: false },
    select: { avatar: true },
  });
  // Historical and interrupted uploads must not remain addressable by name.
  if (owner?.avatar !== filename) throw missing();

  const path = join(getAvatarDirectory(), filename);
  try {
    const before = await lstat(path);
    if (!before.isFile() || !before.size || before.size > MAX_AVATAR_SIZE) throw missing();
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await file.stat();
      if (!info.isFile() || before.dev !== info.dev || before.ino !== info.ino || info.size !== before.size) throw missing();
      const bytes = new Uint8Array(info.size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) throw missing();
        offset += bytesRead;
      }
      const format = detectAvatarImageType(Buffer.from(bytes.buffer));
      if (!format || format.extension !== parsed[2]) throw missing();
      return { bytes, mime: format.mime };
    } finally {
      await file.close();
    }
  } catch (error) {
    if (["ENOENT", "ELOOP", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw missing();
    throw error;
  }
}

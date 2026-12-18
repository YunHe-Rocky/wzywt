import { withRequestCapacity } from "@/lib/request-capacity";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { MAX_AVATAR_SIZE, detectAvatarImageType } from "@/features/profile/server/avatar";
import { join } from "path";
import { getAvatarDirectory } from "@/features/profile/server/avatar-storage";

async function handleGET(req: NextRequest, props: { params: Promise<{ filename: string }> }) {
  const params = await props.params;
  const filename = params.filename;
  if (!/^\d{1,10}_\d{1,32}\.(?:jpg|png|webp)$/.test(filename)) {
    return NextResponse.json({ error: "非法文件名" }, { status: 400 });
  }

  let buffer: Buffer;
  try {
    const path = join(getAvatarDirectory(), filename);
    const before = await lstat(path);
    if (!before.isFile() || before.size > MAX_AVATAR_SIZE) return new NextResponse(null, { status: 404 });
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const info = await file.stat();
      if (!info.isFile() || info.ino !== before.ino || info.size > MAX_AVATAR_SIZE) return new NextResponse(null, { status: 404 });
      buffer = await file.readFile();
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return NextResponse.json({ error: "文件不存在" }, { status: 404 });
    }
    throw error;
  }
  const ext = filename.split(".").pop();
  const contentType = ext === "webp" ? "image/webp" : ext === "png" ? "image/png" : "image/jpeg";

  if (detectAvatarImageType(buffer)?.mime !== contentType) return new NextResponse(null, { status: 404 });
  const bytes = buffer.buffer instanceof ArrayBuffer
    ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.length)
    : Uint8Array.from(buffer);
  return new NextResponse(bytes, {
    headers: {
      "Content-Type": contentType,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=86400, immutable",
    },
  });
}

export const GET = withRequestCapacity(handleGET);

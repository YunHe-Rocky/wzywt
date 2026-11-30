import { constants } from "node:fs";
import { access, mkdir, stat } from "node:fs/promises";
import { resolveAvatarDirectory } from "./avatar-directory.mjs";

export function getAvatarDirectory(): string {
  return resolveAvatarDirectory();
}

export async function ensureAvatarDirectory(): Promise<string> {
  const directory = getAvatarDirectory();
  await mkdir(directory, { recursive: true });
  return directory;
}

export async function checkAvatarStorageHealth(): Promise<void> {
  const directory = getAvatarDirectory();
  const info = await stat(directory);
  if (!info.isDirectory()) throw new Error("AVATAR_DIR is not a directory");
  await access(directory, constants.R_OK | constants.W_OK);
}

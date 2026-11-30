import { join, parse, resolve } from "node:path";

/** @param {Record<string, string | undefined>} environment */
export function resolveAvatarDirectory(environment = process.env, workspace = process.cwd()) {
  const configured = environment.AVATAR_DIR?.trim();
  const mediaRoot = environment.MEDIA_STORAGE_DIR?.trim();
  const directory = resolve(workspace, configured || (mediaRoot ? join(mediaRoot, "avatars") : join(".cache", "avatars")));
  if (directory === parse(directory).root) throw new Error("AVATAR_DIR cannot be a filesystem root");
  return directory;
}

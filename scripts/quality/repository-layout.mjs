import { readdirSync, readFileSync, existsSync } from "node:fs";
import { resolve, relative } from "node:path";
export const root = resolve(import.meta.dirname, "../..");
export const layout = JSON.parse(readFileSync(resolve(root, "config/repository-layout.json"), "utf8"));

// These are generated or environment-owned files, never deletion rules. The
// source catalog must be identical in a clean checkout and after local runs.
const generatedRoots = [
  "node_modules", ".next", ".runtime-workers", ".cache", ".git",
  "public/heroes/images", "public/heroes/skins",
  "data/bak", "data/mysql-bak", "data/docker-backups", "data/cleanup-backups",
  "data/media", "data/avatars",
];
export function isGeneratedPath(name) {
  const path = name.replaceAll("\\", "/");
  if (layout.sourceAssets?.includes(path)) return false;
  if (generatedRoots.some(prefix => path === prefix || path.startsWith(prefix + "/"))) return true;
  if (path.split("/").some(part => ["__pycache__", ".deps"].includes(part))) return true;
  return path.startsWith("tools/promotional-video/")
    && /\.(?:bin|jpeg|jpg|mp3|mp4|png|pyc|wav|webm)$/i.test(path);
}

export function directoryInventory() {
  function visit(directory, category, lifecycle) {
    const name = relative(root, directory).replaceAll("\\", "/");
    if (isGeneratedPath(name)) return [];
    const entries = readdirSync(directory, { withFileTypes: true })
      .filter(entry => !entry.isSymbolicLink() && !isGeneratedPath(name + "/" + entry.name));
    const children = entries.filter(entry => entry.isDirectory())
      .sort((a,b) => a.name.localeCompare(b.name, "en"))
      .flatMap(entry => visit(resolve(directory, entry.name), category, lifecycle));
    const files = entries.filter(entry => entry.isFile());
    // Git does not preserve empty directories.
    if (!files.length && !children.length) return [];
    return [{ "目录": name, "分类": category, "生命周期": lifecycle,
      "直接文件数": files.length,
      "导读": existsSync(resolve(directory, "导读.md")) ? name + "/导读.md" : null }, ...children];
  }
  return Object.entries(layout.roots).flatMap(([name, policy]) =>
    existsSync(resolve(root,name)) && !isGeneratedPath(name)
      ? visit(resolve(root,name),policy.category,policy.lifecycle)
      : []);
}

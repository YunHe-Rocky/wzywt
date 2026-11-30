import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, statSync, unlinkSync, realpathSync } from "node:fs";
import { resolve, isAbsolute, parse } from "node:path";
import { pathToFileURL } from "node:url";
import { purgePlan, mysqlTarget } from "./mysql-target.mjs";

export function maintainDatabase(environment = process.env, run = spawnSync) {
  const project = environment.DEPLOY_PROJECT_NAME || "";
  const directory = environment.BACKUP_DIR || "";
  const days = Number(environment.RETENTION_DAYS || 7);
  if (!/^[A-Za-z0-9._-]+$/.test(project)) throw new Error("DEPLOY_PROJECT_NAME is required");
  if (!isAbsolute(directory) || resolve(directory) === parse(resolve(directory)).root) throw new Error("BACKUP_DIR must be absolute and non-root");
  if (!Number.isSafeInteger(days) || days < 0) throw new Error("RETENTION_DAYS must be a non-negative integer");
  mysqlTarget(environment.DATABASE_URL);
  const purge = purgePlan(environment.DATABASE_URL, environment.BINLOG_RETENTION_DAYS || "30");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const root = realpathSync(directory), before = new Set(readdirSync(root));
  const backup = run(process.execPath, [resolve(import.meta.dirname, "db-backup.mjs"), root], {
    env: { ...environment, MYSQLDUMP_BIN: environment.MYSQLDUMP_BIN || environment.DEPLOY_MYSQLDUMP_BIN || "mysqldump" },
    windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 300_000,
  });
  if (backup.status !== 0) throw new Error("Database backup failed; binary logs were not purged");
  const created = readdirSync(root).filter(name => !before.has(name) && name.startsWith(project + "-") && name.endsWith(".sql") && statSync(resolve(root, name)).size > 0);
  if (created.length !== 1) throw new Error("No single non-empty SQL backup was produced; binary logs were not purged");
  const result = run(environment.DEPLOY_MYSQL_BIN || "mysql", purge.args, {
    env: { ...environment, MYSQL_PWD: purge.password }, windowsHide: true,
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000,
  });
  if (result.status !== 0) throw new Error("Binary log maintenance failed; SQL backup was retained");
  // Retention only touches this project's timestamped regular files in this folder.
  for (const name of before) {
    if (!name.startsWith(project + "-") || !/^\d{14}\.sql$/.test(name.slice(project.length + 1))) continue;
    const file = resolve(root, name);
    if (realpathSync(file) !== file) continue;
    const stat = statSync(file);
    if (stat.isFile() && Date.now() - stat.mtimeMs > (days + 1) * 86400_000) unlinkSync(file);
  }
  return { backup: resolve(root, created[0]), purged: true };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log("[mysql-maintenance] completed: " + maintainDatabase().backup); }
  catch (error) { console.error("[mysql-maintenance] " + (error.code ? "File or process operation failed" : error.message)); process.exitCode = 1; }
}

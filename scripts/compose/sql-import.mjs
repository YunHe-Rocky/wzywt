import { closeSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileDigest } from "./compose-clean-test-data.mjs";

// Only an operator's trusted, complete, single-database mysqldump may be
// supplied. Header/footer checks catch mistakes, not malicious SQL.
export function inspectDump(root, source) {
  const path = resolve(root, source);
  const info = lstatSync(path);
  if (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path || !/\.sql$/i.test(path) || !info.size) {
    throw new Error("--database requires a regular, uncompressed .sql export without links");
  }
  const fd = openSync(path, "r");
  try {
    const tail = Buffer.alloc(Math.min(info.size, 2048));
    const head = Buffer.alloc(Math.min(info.size, 4096));
    readSync(fd, head, 0, head.length, 0);
    readSync(fd, tail, 0, tail.length, info.size - tail.length);
    if (!/^-- MySQL dump /m.test(head.toString()) || !/(?:^|\n)-- Dump completed on [^\r\n]+\s*$/.test(tail.toString())
      || /^(?:CREATE DATABASE|USE )/im.test(head.toString())) {
      throw new Error("--database requires a complete single-schema mysqldump with comments and dump date, without --databases");
    }
  } finally {
    closeSync(fd);
  }
  return { path, bytes: info.size, sha256: fileDigest(path) };
}

const mysql = 'mysql --protocol=TCP --connect-timeout=5 --local-infile=0 -h "$MYSQL_HOST" -P "$MYSQL_PORT" -u "$MYSQL_USER" "$MYSQL_DATABASE"';
const read = (compose, sql) => compose(["run", "--rm", "--no-deps", "-T", "mysql-client",
  'exec ' + mysql + ' -Nse "' + sql + '"'], { capture: true }).trim();

export function requireEmptyTarget(compose, env) {
  if (env.MYSQL_HOST !== "mysql" || env.MYSQL_PORT !== "3306" || !env.MYSQL_USER || env.MYSQL_USER.toLowerCase() === "root"
    || !env.MYSQL_DATABASE || /^(mysql|information_schema|performance_schema|sys)$/i.test(env.MYSQL_DATABASE)) {
    throw new Error("SQL import is limited to a new container application database and a dedicated user");
  }
  const count = read(compose, "SELECT (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE())"
    + " + (SELECT COUNT(*) FROM information_schema.routines WHERE routine_schema=DATABASE())"
    + " + (SELECT COUNT(*) FROM information_schema.events WHERE event_schema=DATABASE())");
  if (count !== "0") throw new Error("SQL target is not empty or could not be checked. No existing schema will be replaced");
}

export function restoreDump(compose, dump, name) {
  if (inspectDump(process.cwd(), dump.path).sha256 !== dump.sha256) throw new Error("SQL export changed after preflight");
  // A file descriptor feeds stdin. No shell interpolation of paths, Docker
  // bind of the database backup, password in argv, or in-memory dump buffer.
  compose(["run", "--name", name, "--no-deps", "-T", "mysql-client",
    "exec " + mysql + " --binary-mode --batch --default-character-set=utf8mb4"], { inputFile: dump.path, capture: true });
  if (fileDigest(dump.path) !== dump.sha256) throw new Error("SQL export changed during import");
  const count = read(compose, "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()"
    + " AND table_name IN ('users', 'tournaments', '_prisma_migrations')");
  if (count !== "3") throw new Error("SQL import did not restore the expected wzywt schema and Prisma migration history");
}

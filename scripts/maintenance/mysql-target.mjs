/** One database authority for both backup and optional server maintenance. */
export function mysqlTarget(databaseUrl) {
  let url;
  try { url = new URL(databaseUrl); } catch { throw new Error("DATABASE_URL is not a valid MySQL connection"); }
  if (url.protocol !== "mysql:" || !url.pathname.slice(1) || !url.username) throw new Error("DATABASE_URL must name a MySQL user and database");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = url.port || "3306";
  let user, password, database;
  try { user = decodeURIComponent(url.username); password = decodeURIComponent(url.password); database = decodeURIComponent(url.pathname.slice(1)); }
  catch { throw new Error("DATABASE_URL contains invalid encoding"); }
  return { host, port, user, password, database, connectionArgs: ["--protocol=TCP", "--host=" + host, "--port=" + port, "--user=" + user] };
}
export function purgePlan(databaseUrl, days = "30") {
  if (!/^[1-9][0-9]*$/.test(String(days)) || Number(days) > 36500) throw new Error("BINLOG_RETENTION_DAYS must be 1-36500");
  const target = mysqlTarget(databaseUrl);
  return { args: [...target.connectionArgs, "--execute=PURGE BINARY LOGS BEFORE DATE_SUB(NOW(), INTERVAL " + days + " DAY)"], password: target.password };
}

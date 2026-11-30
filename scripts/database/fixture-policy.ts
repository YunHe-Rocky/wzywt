export function assertIsolatedTestDatabase(environment: Record<string, string | undefined> = process.env): void {
  if (environment.NODE_ENV === "production") throw new Error("测试造数禁止在 production 运行");
  if (!environment.DATABASE_URL) throw new Error("DATABASE_URL 未配置");
  const url = new URL(environment.DATABASE_URL);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || !/_(?:test|ci)$/.test(url.pathname)) {
    throw new Error("测试造数仅限本机 *_test 或 *_ci 数据库");
  }
}

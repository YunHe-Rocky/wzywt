import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { startWeb } from "../../scripts/runtime/web-application.mjs";

const mode = process.argv[2] || "development";
assert.ok(["development", "production-local", "production-public"].includes(mode), "Expected development, production-local or production-public");
const temporaryRoot = realpathSync(tmpdir());
const temporary = mkdtempSync(join(temporaryRoot, "wzywt-startup-"));
const probe = createServer();
await new Promise(done => probe.listen(0, "127.0.0.1", done));
const port = probe.address().port;
await new Promise(done => probe.close(done));
const address = "http://127.0.0.1:" + port;
const publicMode = mode === "production-public";
const origin = publicMode ? "https://startup.invalid" : address;
// Only anonymous routes are exercised; no job or real database is started.
Object.assign(process.env, {
  DATABASE_URL: "mysql://fixture:fixture@127.0.0.1:1/wzywt_disabled_test?connect_timeout=1&pool_timeout=1",
  SESSION_SECRET: "startup-fixture-only-independent-session-secret-123456789",
  DEPLOY_ENVIRONMENT: publicMode ? "production" : "local", PUBLIC_ORIGIN: origin,
  SESSION_COOKIE_SECURE: "", TRUSTED_PROXY_CIDRS: publicMode ? "127.0.0.1/32" : "",
  MEDIA_STORAGE_DIR: join(temporary, "media"), AVATAR_DIR: join(temporary, "avatars"),
  REDIS_URL: "", REDIS_REQUIRED: "0", MATCH_OCR_ENDPOINT: "", MATCH_OCR_TOKEN: "",
  RESOURCE_GOVERNOR_ENABLED: "0", APP_RUNTIME: "native", APP_ROLE: "web",
});
let running;
const deadline = setTimeout(() => { console.error("Runtime startup timed out"); process.exit(1); }, 180_000);
deadline.unref();
const desktop = "Mozilla/5.0 Windows";
const wechat = "Mozilla/5.0 iPhone Mobile MicroMessenger";
async function request(path, options = {}) {
  return fetch(address + path, { redirect: "manual", headers: { "User-Agent": desktop }, signal: AbortSignal.timeout(90_000), ...options });
}
try {
  running = await startWeb([...(mode === "development" ? ["--dev"] : []), "--hostname", "127.0.0.1", "--port", String(port)]);
  for (const [path, agent] of [["/robots.txt", desktop], ["/login", desktop], ["/m/login", wechat]]) {
    const response = await request(path, { headers: { "User-Agent": agent } });
    await response.arrayBuffer();
    assert.equal(response.status, 200, path);
  }
  const mobile = await request("/login", { headers: { "User-Agent": wechat } });
  assert.ok([307, 308].includes(mobile.status));
  assert.equal(new URL(mobile.headers.get("location"), address).href, origin + "/m/login");
  await mobile.arrayBuffer();
  const anonymous = await request("/api/auth/me");
  assert.equal(anonymous.status, 200);
  assert.equal((await anonymous.json()).user, null);
  const logout = await request("/api/auth/logout", { method: "POST" });
  assert.equal(logout.status, 200);
  assert.equal((await logout.json()).ok, true);
  const cookie = logout.headers.get("set-cookie") || "";
  assert.match(cookie, /wzyt_session=/);
  assert.equal(/;\s*Secure(?:;|$)/i.test(cookie), publicMode);
  const protectedPage = await request("/me");
  assert.ok([307, 308].includes(protectedPage.status));
  assert.equal(new URL(protectedPage.headers.get("location"), address).origin, origin);
  await protectedPage.arrayBuffer();
  console.log(`PASS: ${mode} real HTTP startup, desktop/WeChat-UA pages, redirects and anonymous session cookie policy. No database writes.`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (running) await running.shutdown();
  clearTimeout(deadline);
  assert.equal(dirname(realpathSync(temporary)), temporaryRoot);
  assert.ok(basename(temporary).startsWith("wzywt-startup-"));
  rmSync(temporary, { recursive: true });
}
process.exit(process.exitCode || 0);

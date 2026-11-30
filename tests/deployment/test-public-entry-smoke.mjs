import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { verifyPublicEntry } from "../../scripts/deployment/public-entry-smoke.mjs";
import { parsePublicOrigin } from "../../src/lib/public-origin.ts";

for (const value of ["", "https://good.example@evil.example", "https://good.example/path", "http://good.example", "https://good.example?x=1"]) {
  assert.throws(() => parsePublicOrigin(value, true));
}
assert.equal(parsePublicOrigin("https://arena.example:8443/", true), "https://arena.example:8443");

let origin;
let fault = "";
const wechatDevices = new Set();
const expected = new Map([
  ["/me?tab=history", "/login?redirect=%2Fme%3Ftab%3Dhistory"],
  ["/admin", "/login?redirect=%2Fadmin"],
  ["/?entry=smoke", "/m?entry=smoke"],
  ["/login?redirect=%2Fm%2Fme", "/m/login?redirect=%2Fm%2Fme"],
  ["/m/me?tab=history", "/m/login?redirect=%2Fm%2Fme%3Ftab%3Dhistory"],
  ["/m/heroes?role=mid", "/heroes?role=mid"],
]);
const server = createServer((req, res) => {
  const ua = req.headers["user-agent"] || "";
  const wechat = ua.includes("MicroMessenger");
  if (wechat) wechatDevices.add(/Android/.test(ua) ? "Android" : /iPhone/.test(ua) ? "iPhone" : "Windows");
  if (wechat && fault === "wechat-blocked") {
    res.writeHead(403); res.end("微信访问被错误拒绝");
    return;
  }
  if (wechat && req.url === "/api/health" && fault === "wechat-api-redirect") {
    res.writeHead(307, { Location: `${origin}/m/api/health` }); res.end();
    return;
  }
  if (req.url === "/api/health") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: fault !== "not-ready", releaseId: fault === "stale-release" ? "old" : "test-release", checks: { redis: "degraded" } }));
  } else if (req.url === "/robots.txt") {
    if (fault === "static-redirect" || (wechat && fault === "wechat-static-redirect")) res.writeHead(307, { Location: `${origin}/m/robots.txt` });
    res.end("User-agent: *");
  } else if (["/", "/m", "/m/login?redirect=%2Fm%2Fme", "/login?redirect=%2Fme%3Ftab%3Dhistory"].includes(req.url)) {
    if (wechat && req.url === "/m" && fault === "wechat-page-blocked") res.writeHead(403);
    if (wechat && req.url === "/m" && fault === "wechat-loop") res.writeHead(307, { Location: `${origin}/?entry=smoke` });
    res.end("<html><title>王者演武堂</title></html>");
  } else if (expected.has(req.url)) {
    if (fault === "mobile-overload" && req.url === "/?entry=smoke") {
      res.writeHead(503, { "Retry-After": "2" }); res.end(); return;
    }
    let location = wechat ? origin + expected.get(req.url) : expected.get(req.url);
    if (fault === "external-relative") location = "//outside.example" + expected.get(req.url);
    if (fault === "internal-origin" || (wechat && fault === "wechat-internal-origin")) location = "https://localhost:8001/login";
    if (fault === "lost-query" && req.url === "/me?tab=history") location = `${origin}/login?redirect=%2Fme`;
    res.writeHead(307, { Location: location });
    res.end();
  } else { res.writeHead(404); res.end(); }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
origin = `http://127.0.0.1:${server.address().port}`;
try {
  const cli = await promisify(execFile)(process.execPath, ["scripts/deployment/public-entry-smoke.mjs", origin, "test-release"], {
    windowsHide: true, env: { ...process.env, DEPLOY_ENVIRONMENT: "local", SESSION_COOKIE_SECURE: "" },
  });
  assert.match(cli.stdout, /redirects=ok wechat=ok/, "local CLI must perform browser and WeChat entry checks");
  assert.deepEqual([...wechatDevices].sort(), ["Android", "Windows", "iPhone"].sort());
  await assert.rejects(promisify(execFile)(process.execPath, ["scripts/deployment/public-entry-smoke.mjs", origin, "wrong-release"], {
    windowsHide: true, env: { ...process.env, DEPLOY_ENVIRONMENT: "local", SESSION_COOKIE_SECURE: "" },
  }), /activated release/, "local CLI must reject a stale release");
  const health = await verifyPublicEntry(origin, "test-release");
  assert.equal(health.checks.redis, "degraded", "optional Redis degradation remains visible");
  fault = "mobile-overload";
  await assert.rejects(() => verifyPublicEntry(origin, "test-release"),
    /手机浏览器 GET \/\?entry=smoke: expected HTTP 307, received HTTP 503 \(Retry-After: 2s\)/);
  for (fault of [
    "not-ready", "stale-release", "internal-origin", "external-relative", "lost-query", "static-redirect",
    "wechat-blocked", "wechat-page-blocked", "wechat-loop", "wechat-internal-origin",
    "wechat-api-redirect", "wechat-static-redirect",
  ]) {
    await assert.rejects(() => verifyPublicEntry(origin, "test-release"), undefined, `smoke must reject ${fault}`);
  }
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
console.log("Public-entry smoke rejects stale releases, failed readiness, wrong redirects and WeChat-specific blocks/loops on pages, APIs and static files.");

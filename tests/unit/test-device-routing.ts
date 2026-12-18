import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config, middleware } from "../../src/middleware";
import { resolveSessionCookieSecure } from "../../src/lib/session-config";
// Routing/auth boundaries are exercised separately from enabled-mode pressure
// admission and streaming regressions in test-resource-governor.mjs.
process.env.RESOURCE_GOVERNOR_ENABLED = "0";

for (const endpoint of ["combat-posts", "me/avatar", "tournaments/1/matches/2/screenshots/SCORE"]) {
  const url = "/api/" + endpoint;
  assert.equal(unstable_doesMiddlewareMatch({ config, url }), false, "multipart bodies must not be cloned: " + url);
  for (const suffix of ["/next", "/secret.jpg"]) {
    assert.equal(unstable_doesMiddlewareMatch({ config, url: url + suffix }), true, "neighboring routes must retain admission: " + url + suffix);
  }
}
for (const url of ["/api/combat-posts/1/video", "/api/combat-posts-edit", "/api/me/avatar-backup", "/api/me", "/api/auth/login", "/api/x.png", "/m/me", "/"]) {
  assert.equal(unstable_doesMiddlewareMatch({ config, url }), true, url);
}

const desktop = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36";
const mobile = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
function response(path: string, ua: string) {
  const previous = process.env.PUBLIC_ORIGIN;
  process.env.PUBLIC_ORIGIN = "https://arena.example";
  try {
    return middleware(new NextRequest(`https://arena.example${path}`, { headers: { "user-agent": ua } }));
  } finally {
    if (previous === undefined) delete process.env.PUBLIC_ORIGIN;
    else process.env.PUBLIC_ORIGIN = previous;
  }
}

function proxiedResponse(path: string, ua: string) {
  return middleware(new NextRequest(`https://localhost:8001${path}`, {
    headers: {
      "host": "ywt.yunhe.ink",
      "user-agent": ua,
      "x-forwarded-proto": "https",
    },
  }));
}

function assertUncacheableRedirect(response: Response, label: string) {
  assert.equal(response.headers.get("cache-control"), "private, no-store", `${label} must not be cached`);
  assert.match(response.headers.get("vary") || "", /(?:^|,\s*)User-Agent(?:\s*,|$)/i, `${label} must vary by device user agent`);
}

// Public redirects must use deployment configuration, never the internal URL or
// client-controlled Host / forwarding headers. Reverting the auth branch to
// new URL(loginPath, req.url) must fail these assertions.
const previousOrigin = process.env.PUBLIC_ORIGIN;
const previousDeploymentEnvironment = process.env.DEPLOY_ENVIRONMENT;
delete process.env.DEPLOY_ENVIRONMENT;
process.env.PUBLIC_ORIGIN = "https://ywt.yunhe.ink";
try {
  const desktopAuthRedirect = proxiedResponse("/me?tab=history", desktop);
  assert.equal(desktopAuthRedirect.headers.get("location"),
    "https://ywt.yunhe.ink/login?redirect=%2Fme%3Ftab%3Dhistory");
  assertUncacheableRedirect(desktopAuthRedirect, "desktop auth redirect");
  assert.equal(proxiedResponse("/admin?section=users", desktop).headers.get("location"),
    "https://ywt.yunhe.ink/login?redirect=%2Fadmin%3Fsection%3Dusers");
  assert.equal(proxiedResponse("/m/me?tab=history", mobile).headers.get("location"),
    "https://ywt.yunhe.ink/m/login?redirect=%2Fm%2Fme%3Ftab%3Dhistory");
  const mobileDeviceRedirect = proxiedResponse("/?entry=home", mobile);
  assert.equal(mobileDeviceRedirect.headers.get("location"), "https://ywt.yunhe.ink/m?entry=home");
  assertUncacheableRedirect(mobileDeviceRedirect, "mobile device redirect");
  assert.equal(proxiedResponse("/login", mobile).headers.get("location"), "https://ywt.yunhe.ink/m/login");
  assert.equal(proxiedResponse("/m/heroes?role=mid", desktop).headers.get("location"), "https://ywt.yunhe.ink/heroes?role=mid");
  for (const headers of [
    { host: "evil.example", "x-forwarded-host": "evil.example", "x-forwarded-proto": "http" },
    { host: "user@evil.example", "x-forwarded-host": "evil.example", "x-forwarded-proto": "https,http" },
  ] satisfies Record<string, string>[]) {
    const result = middleware(new NextRequest("https://localhost:8001/me", { headers: { ...headers, "user-agent": desktop } }));
    assert.equal(result.headers.get("location"), "https://ywt.yunhe.ink/login?redirect=%2Fme");
  }
  process.env.PUBLIC_ORIGIN = "https://arena.example:8443";
  assert.equal(proxiedResponse("/me", desktop).headers.get("location"), "https://arena.example:8443/login?redirect=%2Fme");
  for (const origin of ["https://good.example@evil.example", "https://good.example/path", "javascript:alert(1)", "https://good.example?bad=1"]) {
    process.env.PUBLIC_ORIGIN = origin;
    assert.equal(proxiedResponse("/me", desktop).status, 503, `reject malformed PUBLIC_ORIGIN: ${origin}`);
  }
  const previousMode = process.env.NODE_ENV;
  try {
    Reflect.set(process.env, "NODE_ENV", "production");
    delete process.env.PUBLIC_ORIGIN;
    assert.equal(proxiedResponse("/me", desktop).status, 503, "production fails closed without PUBLIC_ORIGIN");
    process.env.PUBLIC_ORIGIN = "http://arena.example";
    assert.equal(proxiedResponse("/me", desktop).status, 503, "production requires HTTPS");
    process.env.DEPLOY_ENVIRONMENT = "local";
    process.env.PUBLIC_ORIGIN = "http://192.168.1.73:8001";
    assert.equal(proxiedResponse("/me?tab=history", desktop).headers.get("location"),
      "http://192.168.1.73:8001/login?redirect=%2Fme%3Ftab%3Dhistory");
    assert.equal(proxiedResponse("/?entry=home", mobile).headers.get("location"),
      "http://192.168.1.73:8001/m?entry=home");
    process.env.PUBLIC_ORIGIN = "http://arena.example";
    assert.equal(proxiedResponse("/me", desktop).status, 503, "local HTTP requires a private address");
    delete process.env.DEPLOY_ENVIRONMENT;
    Reflect.set(process.env, "NODE_ENV", "development");
    delete process.env.PUBLIC_ORIGIN;
    assert.equal(proxiedResponse("/me", desktop).headers.get("location"), "https://localhost:8001/login?redirect=%2Fme", "development ignores spoofable forwarding headers");
  } finally {
    if (previousMode === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
    else Reflect.set(process.env, "NODE_ENV", previousMode);
  }
} finally {
  if (previousDeploymentEnvironment === undefined) delete process.env.DEPLOY_ENVIRONMENT;
  else process.env.DEPLOY_ENVIRONMENT = previousDeploymentEnvironment;
  if (previousOrigin === undefined) delete process.env.PUBLIC_ORIGIN;
  else process.env.PUBLIC_ORIGIN = previousOrigin;
}

assert.equal(response("/heroes?role=mid", mobile).headers.get("location"), "https://arena.example/m/heroes?role=mid");
assert.equal(response("/m/heroes?role=mid", desktop).headers.get("location"), "https://arena.example/heroes?role=mid");
assert.equal(response("/m", desktop).headers.get("location"), "https://arena.example/");
assert.equal(response("/monitor", desktop).headers.get("location"), null);
assert.equal(response("/m/heroes", mobile).headers.get("location"), null);
assert.equal(response("/art/arena.webp", mobile).headers.get("location"), null);
assert.equal(response("/fonts/yanwu-lobby-serif.woff2", mobile).headers.get("location"), null);
assert.equal(response("/api/heroes", mobile).headers.get("location"), null);
for (const path of ["/member", "/administer", "/meadow"]) {
  assert.equal(response(path, desktop).headers.get("location"), null, `unknown ${path} must reach the 404 handler`);
  assert.equal(response(`/m${path}`, mobile).headers.get("location"), null);
}
for (const path of ["/api/authorship", "/api/heroes-private", "/api/resources-admin", "/api/healthcheck"]) {
  assert.equal(response(path, desktop).status, 401, `${path} must not inherit a public API prefix`);
}
for (const path of ["/api/auth/me", "/api/heroes/1", "/api/resources/leases"]) {
  assert.equal(response(path, mobile).status, 200, `${path} must remain in its public API subtree`);
}
{
  const original = process.env.PUBLIC_ORIGIN;
  const origin = "https://arena.example";
  process.env.PUBLIC_ORIGIN = origin;
  const api = (path: string, method: string, headers: Record<string, string> = {}) =>
    middleware(new NextRequest(origin + "/api/" + path, { method, headers }));
  try {
    for (const [path, method] of [["auth/change-password", "POST"], ["auth/security-question", "POST"],
      ["auth/me", "DELETE"], ["announcements", "POST"], ["heroes", "POST"], ["heroes/watch", "POST"],
      ["heroes/1", "PATCH"], ["resources/internal", "GET"], ["auth/anything", "GET"], ["tournaments/public/internal", "GET"]]) {
      const denied = api(path, method);
      assert.equal(denied.status, 401, method + " " + path);
      assert.equal(denied.headers.get("cache-control"), "no-store");
      assert.ok(denied.headers.get("x-request-id"));
    }
    for (const method of ["POST", "PATCH", "DELETE"]) {
      assert.equal(api("resources/leases", method, { origin }).status, 200);
      assert.equal(api("resources/leases", method, { origin: "https://unrelated.example" }).status, 403);
    }
    assert.equal(api("auth/login", "POST", { origin: "null" }).status, 403);
    assert.equal(api("auth/logout", "POST", { "sec-fetch-site": "cross-site" }).status, 403);
    assert.equal(api("auth/logout", "POST").status, 200);
    assert.equal(api("auth/register", "POST", { origin, "sec-fetch-site": "same-origin" }).status, 200);
    assert.equal(api("auth/me", "DELETE", { origin: "https://other.example", cookie: "wzyt_session=opaque" }).status, 403);
    process.env.PUBLIC_ORIGIN = "http://192.168.1.73:8001";
    assert.equal(api("auth/login", "POST", { origin: process.env.PUBLIC_ORIGIN }).status, 200);
    assert.equal(api("auth/login", "POST", { origin: "http://192.168.1.73:8002" }).status, 403);
  } finally {
    if (original === undefined) delete process.env.PUBLIC_ORIGIN;
    else process.env.PUBLIC_ORIGIN = original;
  }
}
assert.equal(response("/robots.txt-extra", mobile).headers.get("location"), "https://arena.example/m/robots.txt-extra");
// WeChat uses the same access rules as other browsers in both deployment modes.
const wechatEnvironmentKeys = ["NODE_ENV", "DEPLOY_ENVIRONMENT", "PUBLIC_ORIGIN", "SESSION_COOKIE_SECURE"] as const;
const savedWechatEnvironment = new Map(wechatEnvironmentKeys.map(key => [key, process.env[key]]));
try {
  Reflect.set(process.env, "NODE_ENV", "production");
  delete process.env.SESSION_COOKIE_SECURE;
  for (const deployment of [
    { mode: "production", origin: "https://ywt.yunhe.ink", secure: true },
    { mode: "local", origin: "http://192.168.1.73:8001", secure: false },
  ]) {
    process.env.DEPLOY_ENVIRONMENT = deployment.mode;
    process.env.PUBLIC_ORIGIN = deployment.origin;
    assert.equal(resolveSessionCookieSecure(), deployment.secure, `${deployment.mode}: cookie must match the protocol`);
    for (const client of [
      { name: "微信 Android", mobile: true, ua: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/122.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.60" },
      { name: "微信 iPhone", mobile: true, ua: `${mobile} MicroMessenger/8.0.60` },
      { name: "微信 Windows", mobile: false, ua: `${desktop} MicroMessenger/4.0.0.20 WindowsWechat` },
    ]) {
      const label = `${deployment.mode} ${client.name}`;
      const home = proxiedResponse("/?entry=wechat", client.ua);
      assert.equal(home.status, client.mobile ? 307 : 200, `${label}: home access`);
      assert.equal(home.headers.get("location"), client.mobile ? `${deployment.origin}/m?entry=wechat` : null);
      if (client.mobile) assertUncacheableRedirect(home, label);
      const prefix = client.mobile ? "/m" : "";
      for (const path of [prefix || "/", `${prefix}/login`, `${prefix}/heroes`]) {
        const page = proxiedResponse(path, client.ua);
        assert.equal(page.status, 200, `${label}: public page ${path}`);
        assert.equal(page.headers.get("location"), null, `${label}: no redirect loop`);
      }
      const auth = proxiedResponse(`${prefix}/me?tab=history`, client.ua);
      assert.equal(auth.status, 307, `${label}: protected page must require login`);
      const target = encodeURIComponent(`${prefix}/me?tab=history`);
      assert.equal(auth.headers.get("location"), `${deployment.origin}${prefix}/login?redirect=${target}`);
      assertUncacheableRedirect(auth, `${label} login`);
      for (const path of ["/api/health", "/api/heroes", "/robots.txt", "/art/arena.webp", "/fonts/yanwu-lobby-serif.woff2", "/_next/static/app.js"]) {
        const resource = proxiedResponse(path, client.ua);
        assert.equal(resource.status, 200, `${label}: ${path} must pass through`);
        assert.equal(resource.headers.get("location"), null);
      }
      const privateApi = proxiedResponse("/api/me", client.ua);
      assert.equal(privateApi.status, 401, `${label}: private APIs still require login`);
      assert.equal(privateApi.headers.get("location"), null);
    }
  }
} finally {
  for (const key of wechatEnvironmentKeys) {
    const value = savedWechatEnvironment.get(key);
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else Reflect.set(process.env, key, value);
  }
}
console.log("Device routing passed: browser/WeChat access, canonical redirects, API boundaries and cookies in public HTTPS and local HTTP modes.");

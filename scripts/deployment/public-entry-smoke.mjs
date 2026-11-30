import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { parsePublicOrigin, resolveDeploymentEntry } from "../../src/lib/public-origin.ts";

const desktop = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36";
const mobile = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const wechatClients = [
  { name: "微信 Android", mobile: true, ua: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/122.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.60" },
  { name: "微信 iPhone", mobile: true, ua: `${mobile} MicroMessenger/8.0.60` },
  { name: "微信 Windows", mobile: false, ua: `${desktop} MicroMessenger/4.0.0.20 WindowsWechat` },
];

// No credentials, no automatic redirects, and a bounded timeout for every probe.
export async function verifyPublicEntry(origin, expectedRelease) {
  origin = parsePublicOrigin(origin);
  assert.ok(expectedRelease, "Expected release ID is required");
  const request = async (path, ua, status, client) => {
    let response;
    try {
      response = await fetch(`${origin}${path}`, {
        redirect: "manual", signal: AbortSignal.timeout(10_000),
        headers: { "User-Agent": ua, "Cache-Control": "no-cache" },
      });
    } catch (error) {
      throw new Error(`${client} GET ${path} failed (${error.cause?.code ?? error.name})`, { cause: error });
    }
    if (response.status !== status) {
      const retry = response.headers.get("retry-after");
      await response.body?.cancel();
      const hint = /^\d{1,8}$/.test(retry ?? "") ? ` (Retry-After: ${retry}s)` : "";
      throw new Error(`${client} GET ${path}: expected HTTP ${status}, received HTTP ${response.status}${hint}`);
    }
    return response;
  };
  const checkRedirect = async (path, ua, location, label) => {
    const response = await request(path, ua, 307, label);
    await response.body?.cancel();
    const target = response.headers.get("location");
    assert.ok(target, `${label}: missing Location for ${path}`);
    assert.equal(new URL(target, response.url).href, `${origin}${location}`, `${label}: wrong public redirect for ${path}`);
  };
  const checkAccessible = async (path, ua, label) => {
    const response = await request(path, ua, 200, label);
    await response.body?.cancel();
    assert.equal(response.headers.get("location"), null, `${label}: unexpected redirect for ${path}`);
  };
  const health = await request("/api/health", desktop, 200, "健康检查");
  const body = await health.json();
  assert.equal(body.ok, true, "Public health must be ready");
  assert.equal(body.releaseId, expectedRelease, "Public health must match the activated release");
  assert.ok(!Object.values(body.checks || {}).includes("failed"), "Public health has failed checks");
  for (const [path, ua, location] of [
    ["/me?tab=history", desktop, "/login?redirect=%2Fme%3Ftab%3Dhistory"],
    ["/admin", desktop, "/login?redirect=%2Fadmin"],
    ["/?entry=smoke", mobile, "/m?entry=smoke"],
    ["/login?redirect=%2Fm%2Fme", mobile, "/m/login?redirect=%2Fm%2Fme"],
    ["/m/me?tab=history", mobile, "/m/login?redirect=%2Fm%2Fme%3Ftab%3Dhistory"],
    ["/m/heroes?role=mid", desktop, "/heroes?role=mid"],
  ]) {
    await checkRedirect(path, ua, location, ua === mobile ? "手机浏览器" : "桌面浏览器");
  }
  for (const path of ["/api/health", "/robots.txt"]) {
    await checkAccessible(path, mobile, "手机 API/静态文件");
  }
  // Check the landing pages too: a correct Location can still lead to a block or loop.
  // These HTTP probes exercise the site and proxy, not the native WeChat safety service.
  for (const client of wechatClients) {
    if (client.mobile) {
      await checkRedirect("/?entry=smoke", client.ua, "/m?entry=smoke", client.name);
      await checkRedirect("/login?redirect=%2Fm%2Fme", client.ua, "/m/login?redirect=%2Fm%2Fme", client.name);
      await checkRedirect("/m/me?tab=history", client.ua, "/m/login?redirect=%2Fm%2Fme%3Ftab%3Dhistory", client.name);
      await checkAccessible("/m", client.ua, client.name);
      await checkAccessible("/m/login?redirect=%2Fm%2Fme", client.ua, client.name);
    } else {
      await checkRedirect("/m/heroes?role=mid", client.ua, "/heroes?role=mid", client.name);
      await checkRedirect("/me?tab=history", client.ua, "/login?redirect=%2Fme%3Ftab%3Dhistory", client.name);
      await checkAccessible("/", client.ua, client.name);
      await checkAccessible("/login?redirect=%2Fme%3Ftab%3Dhistory", client.ua, client.name);
    }
    for (const path of ["/api/health", "/robots.txt"]) {
      await checkAccessible(path, client.ua, client.name);
    }
  }
  return body;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [origin, release] = process.argv.slice(2);
    const approved = resolveDeploymentEntry(origin, process.env.DEPLOY_ENVIRONMENT, process.env.SESSION_COOKIE_SECURE).origin;
    if (release === "--validate-origin") console.log(approved);
    else {
      const health = await verifyPublicEntry(approved, release);
      console.log(`[public-entry] release=${release} origin=${approved} redirects=ok wechat=ok redis=${health.checks?.redis || "not-disclosed"}`);
    }
  } catch (error) {
    console.error(`[public-entry] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

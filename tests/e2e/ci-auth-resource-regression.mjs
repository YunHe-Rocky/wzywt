import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { request } from "playwright";
import { launchBrowser, selectedProfiles } from "../support/browser-profiles.mjs";

const baseUrl = process.env.E2E_BASE_URL || "https://localhost:8443";
const password = "Ci-browser-2026!";
let username;
const prisma = new PrismaClient();

function assertSafeTestDatabase() {
  if (process.env.E2E_ALLOW_TEST_DATABASE !== "1") {
    throw new Error("Refusing browser fixture mutation without E2E_ALLOW_TEST_DATABASE=1");
  }
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is required");
  const url = new URL(raw);
  const database = url.pathname.replace(/^\//, "").split("?")[0].toLowerCase();
  const localHost = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!localHost || (!database.endsWith("_ci") && !database.endsWith("_test"))) {
    throw new Error(`Refusing browser fixture mutation against ${url.hostname}/${database || "<empty>"}`);
  }
}

function profileReady(page) {
  return Promise.all(["roles", "heroes"].map(async name => {
    const response = await page.waitForResponse(result =>
      result.request().method() === "GET" && new URL(result.url()).pathname === "/api/users/me/" + name);
    assert.equal(response.status(), 200, response.url());
    await response.json();
  }));
}

async function login(page, prefix) {
  await page.goto(`${baseUrl}${prefix}/login?redirect=${encodeURIComponent(`${prefix}/me?tab=history#recent`)}`, { waitUntil: "domcontentloaded" });
  await page.locator("#username").fill(username);
  await page.locator("#password").fill(password);
  const [loginResponse] = await Promise.all([
    page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/auth/login"),
    profileReady(page),
    page.getByRole("button", { name: "登录", exact: true }).click(),
  ]);
  assert.equal(loginResponse.status(), 200);
  const setCookie = await loginResponse.headerValue("set-cookie");
  // WebKit on Windows reports None even for addCookies({sameSite: "Lax"}).
  // Assert our real response's contract, plus actual persistence below.
  assert.match(setCookie || "", /;\s*SameSite=Lax(?:;|$)/i);
  await page.waitForURL((url) => !url.pathname.endsWith("/login"), { timeout: 15_000 });
  await page.getByRole("button", { name: "打开用户菜单" }).waitFor();
  assert.equal(new URL(page.url()).origin, baseUrl);
  assert.equal(new URL(page.url()).pathname, `${prefix}/me`);
  assert.equal(new URL(page.url()).searchParams.get("tab"), "history");
  assert.equal(new URL(page.url()).hash, "#recent");
  const cookie = (await page.context().cookies()).find((item) => item.name === "wzyt_session");
  assert.ok(cookie?.httpOnly, "real session must be stored as HttpOnly");
  assert.equal(cookie.secure, process.env.DEPLOY_ENVIRONMENT !== "local", "session Secure must match the tested deployment mode");
  // Use the contracts the page actually depends on. Background traffic and
  // pending service requests can keep networkidle from ever being reached.
  await Promise.all([profileReady(page), page.reload({ waitUntil: "domcontentloaded" })]);
  await page.getByRole("button", { name: "打开用户菜单" }).waitFor();
  assert.equal((await (await page.context().request.get(`${baseUrl}/api/auth/me`)).json()).user?.username, username,
    "session must survive a page refresh");
}

async function changeRecoveryQuestion(page, context) {
  const prior = await request.newContext({ storageState: await context.storageState(), ignoreHTTPSErrors: true });
  try {
    assert.equal((await (await prior.get(baseUrl + "/api/auth/me")).json()).user?.username, username);
    const bad = await prior.post(baseUrl + "/api/auth/security-question", {
      data: { securityQuestion: "你的出生城市是？", securityAnswer: "不应被保存" },
    });
    assert.equal(bad.status(), 400, "an authenticated cookie alone cannot change the recovery question");
    await page.getByRole("button", { name: "打开用户菜单" }).click();
    await page.getByRole("button", { name: "设置安全问题", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "设置安全问题" });
    await dialog.getByLabel("当前密码").fill(password);
    await dialog.getByLabel("新安全问题").selectOption("__custom__");
    await dialog.getByLabel("自定义问题").fill("CI recovery question");
    await dialog.getByLabel("新安全答案").fill("fixture-answer");
    const [save] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/auth/security-question"),
      dialog.getByRole("button", { name: "保存安全问题" }).click(),
    ]);
    assert.equal(save.status(), 200);
    await dialog.waitFor({ state: "hidden" });
    const refreshed = await context.request.get(baseUrl + "/api/auth/me");
    assert.equal((await refreshed.json()).user?.securityQuestion, "CI recovery question");
    assert.equal((await (await prior.get(baseUrl + "/api/auth/me")).json()).user, null, "the previous cookie must be invalidated");
  } finally {
    await prior.dispose();
  }
}

async function assertPrivateDenied(client, leaseId) {
  const data = await client.get(`${baseUrl}/api/resources/data`, { params: { leaseId, resource: "tournaments.lobby" } });
  const renew = await client.patch(`${baseUrl}/api/resources/leases`, { data: { leaseId } });
  for (const result of [data, renew]) {
    assert.ok([401, 403, 410].includes(result.status()), `revoked private lease must be denied, got ${result.status()}`);
  }
}

async function rejectUnknownFields(client) {
  const match = baseUrl + "/api/tournaments/1/matches/1";
  for (const url of [baseUrl + "/api/combat-posts", baseUrl + "/api/me/avatar", match + "/screenshots/SCORE"]) {
    const result = await client.post(url, { headers: { Origin: "https://untrusted.invalid", "X-Request-Id": "external-value" } });
    assert.equal(result.status(), 403, url);
    assert.notEqual(result.headers()["x-request-id"], "external-value");
    assert.equal((await result.json()).code, "ORIGIN_REJECTED");
  }
  for (const [method, url] of [
    ["POST", baseUrl + "/api/resources/leases"], ["PATCH", baseUrl + "/api/resources/leases"],
    ["DELETE", baseUrl + "/api/resources/leases"], ["PUT", match + "/confirmation"],
    ["POST", match + "/submit"], ["POST", match + "/disputes"], ["POST", match + "/tactics/red"],
    ["PATCH", match + "/tactics/red/layers/1"], ["DELETE", match + "/tactics/red/markers/1"],
    ["PUT", match + "/tactics/red/layers/1/route"], ["POST", baseUrl + "/api/combat-posts/1/comments"],
  ]) {
    const result = await client.fetch(url, { method, data: { unexpectedField: "invalid" } });
    assert.equal(result.status(), 400, method + " " + url);
    assert.equal((await result.json()).code, "VALIDATION_ERROR");
  }
  for (const path of ["announcements?full=true&full=false", "resources/data?leaseId=1&leaseId=2&resource=home",
    "combat-posts?page=1&page=2", "combat-posts?page=1e2", "combat-posts/1?commentCursor=1&commentCursor=2"]) {
    const result = await client.get(baseUrl + "/api/" + path);
    assert.equal(result.status(), 400, path);
    assert.equal((await result.json()).code, "VALIDATION_ERROR");
  }
}

async function exerciseImageUploads(client, userId) {
  const { default: sharp } = await import("sharp");
  const small = await sharp({ create: { width: 960, height: 540, channels: 3, background: "#287875" } })
    .withMetadata().png().toBuffer();
  const png = buffer => ({ name: "fixture.png", mimeType: "image/png", buffer });

  const profile = baseUrl + "/api/me/avatar";
  assert.equal((await client.post(profile, { multipart: { avatar: png(small), extra: "1" } })).status(), 400);
  let oldAvatar;
  for (let attempt = 0; attempt < 2; attempt++) {
    const upload = await client.post(profile, { multipart: { avatar: png(small) } });
    assert.equal(upload.status(), 200);
    const { avatar } = await upload.json();
    assert.match(avatar, /^\d+_\d+\.webp$/);
    const url = baseUrl + "/api/avatars/" + avatar;
    const saved = await client.get(url);
    assert.equal(saved.status(), 200);
    assert.match(saved.headers()["cache-control"], /no-store/);
    const info = await sharp(await saved.body()).metadata();
    assert.equal(info.format, "webp");
    assert.equal(info.width, 512);
    assert.equal(info.exif, undefined);
    if (oldAvatar) {
      assert.equal((await client.get(oldAvatar)).status(), 404);
      assert.deepEqual(await readdir(process.env.AVATAR_DIR), [avatar]);
    }
    oldAvatar = url;
  }

  // An uncompressed PNG crosses the middleware cloning threshold without
  // storing another large binary fixture in the repository.
  const large = await sharp({ create: { width: 2048, height: 1856, channels: 3, background: "#287875" } })
    .png({ compressionLevel: 0 }).toBuffer();
  assert.ok(large.length > 10 * 1024 ** 2 && large.length < 12 * 1024 ** 2);
  const room = await prisma.tournament.create({
    data: {
      code: randomUUID().slice(0, 8), name: "CI image upload", deadline: new Date(Date.now() + 60_000),
      admins: { create: { userId, role: "owner" } }, matches: { create: { createdById: userId } },
    },
    include: { matches: true },
  });
  const matchId = room.matches[0].id;
  try {
    const url = `${baseUrl}/api/tournaments/${room.id}/matches/${matchId}/screenshots/DATA`;
    assert.equal((await client.post(url, { multipart: { file: png(small), extra: "1" } })).status(), 400);
    let previous;
    for (const bytes of [small, large]) {
      const upload = await client.post(url, { multipart: { file: png(bytes) } });
      assert.equal(upload.status(), 200);
      const row = await prisma.matchScreenshot.findFirstOrThrow({ where: { matchId, type: "DATA" } });
      assert.equal(row.sha256, createHash("sha256").update(bytes).digest("hex"));
      const path = join(process.env.MEDIA_STORAGE_DIR, row.storageKey);
      assert.deepEqual(await readFile(path), bytes);
      if (previous) await assert.rejects(stat(previous), { code: "ENOENT" });
      previous = path;
    }
    assert.equal((await client.get(url)).status(), 403, "only a site administrator can download raw evidence");
    assert.equal(await prisma.mediaUploadReservation.count({ where: { userId } }), 0);
    console.log("Private avatar re-encoding, large screenshot, replacement cleanup and access controls passed.");
    return [small.length, large.length];
  } finally {
    await prisma.internalMatch.delete({ where: { id: matchId } });
    await prisma.tournament.delete({ where: { id: room.id } });
  }
}

async function exerciseUploadAndRevocation(context, authorId, revoke, screenshotSizes) {
  const bytes = await readFile("tools/promotional-video/yanwu-arena-promo-1080p.mp4");
  const url = baseUrl + "/api/combat-posts";
  const title = "CI video " + randomUUID();
  const file = { name: "sample.mp4", mimeType: "video/mp4", buffer: bytes };
  const created = await context.request.post(url, { multipart: { title, content: "CI fixture", video: file } });
  assert.equal(created.status(), 201, "the Web entry must accept a valid MP4");
  const { post } = await created.json();
  const row = await prisma.combatPost.findUniqueOrThrow({ where: { id: post.id } });
  assert.equal(row.authorId, authorId);
  assert.equal(row.sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.equal(row.size, bytes.length);
  const range = await context.request.get(url + "/" + post.id + "/video", { headers: { Range: "bytes=100-299" } });
  assert.equal(range.status(), 206);
  assert.deepEqual(await range.body(), bytes.subarray(100, 300));

  // Keep the final bytes back until the server owns a reservation. Revoking
  // the cookie before the first byte would only test the entry check.
  const cookie = (await context.cookies(baseUrl)).find(item => item.name === "wzyt_session");
  assert.ok(cookie);
  const boundary = "ci-" + randomUUID();
  const start = Buffer.from([
    "--" + boundary, 'Content-Disposition: form-data; name="title"', "", title,
    "--" + boundary, 'Content-Disposition: form-data; name="content"', "", "revoked before commit",
    "--" + boundary, 'Content-Disposition: form-data; name="video"; filename="revoked.mp4"', "Content-Type: video/mp4", "", "",
  ].join("\r\n"));
  const end = Buffer.from("\r\n--" + boundary + "--\r\n");
  const send = url.startsWith("https:") ? httpsRequest : httpRequest;
  const stream = send(url, { method: "POST", timeout: 25_000, headers: {
    Cookie: cookie.name + "=" + cookie.value, Origin: baseUrl, "Content-Type": "multipart/form-data; boundary=" + boundary,
    "Content-Length": String(start.length + bytes.length + end.length),
  } });
  stream.on("timeout", () => stream.destroy(new Error("upload timed out")));
  const completed = new Promise(resolve => {
    stream.once("response", response => { response.resume(); resolve({ status: response.statusCode }); });
    stream.once("error", error => resolve({ error }));
    stream.once("close", () => resolve({ error: new Error("stream closed before receipt") }));
  });
  try {
    stream.write(start);
    stream.write(bytes.subarray(0, 64 * 1024));
    const pending = { userId: authorId, kind: "combat-video" };
    const until = Date.now() + 12_000;
    while (!await prisma.mediaUploadReservation.count({ where: pending })) {
      if (stream.destroyed || Date.now() >= until) {
        stream.destroy();
        const result = await completed;
        throw result.error || new Error("no in-flight reservation, HTTP " + result.status);
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    await revoke();
    stream.write(bytes.subarray(64 * 1024));
    stream.end(end);
    const result = await completed;
    if (result.error) throw result.error;
    assert.equal(result.status, 401, "revocation while uploading must prevent publication");
    assert.equal(await prisma.mediaUploadReservation.count({ where: pending }), 0);
    assert.equal(await prisma.combatPost.count({ where: { authorId } }), 1);
    const usage = await prisma.mediaUploadUsage.findMany({ where: { userId: authorId } });
    assert.deepEqual(usage.map(entry => Number(entry.bytes)).sort((a, b) => a - b),
      [...screenshotSizes, bytes.length].sort((a, b) => a - b), "only successful uploads count, including replaced evidence");
    const files = await readdir(process.env.MEDIA_STORAGE_DIR, { recursive: true, withFileTypes: true });
    const videos = files.filter(entry => entry.isFile() && entry.name.endsWith(".mp4"));
    assert.deepEqual(videos.map(entry => entry.name), [row.videoStorageKey.split("/").at(-1)]);
    console.log("MP4 upload, range read, mid-stream session revocation and quota cleanup passed.");
  } finally {
    stream.destroy();
  }
}

async function acquirePrivate(client) {
  const response = await client.post(`${baseUrl}/api/resources/leases`, { data: { page: "tournaments" } });
  assert.equal(response.status(), 200);
  return (await response.json()).lease.id;
}

assertSafeTestDatabase();
assert.equal(new URL(baseUrl).protocol, process.env.DEPLOY_ENVIRONMENT === "local" ? "http:" : "https:");
try {
for (const profile of selectedProfiles()) {
username = `ci_e2e_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const fixture = await prisma.user.create({
  data: {
    username,
    passwordHash: await bcrypt.hash(password, 10),
    securityQuestion: "CI browser fixture",
    securityAnswerHash: await bcrypt.hash("fixture-answer", 10),
  },
});

let browser;
const browserErrors = [];
try {
  browser = await launchBrowser(profile);
  const context = await browser.newContext({ ...profile.options, locale: "zh-CN", reducedMotion: "reduce", ignoreHTTPSErrors: true });
  const page = await context.newPage();
  page.on("pageerror", (error) => {
    console.error(profile.name, new URL(page.url()).pathname, error.message);
    browserErrors.push(error.message);
  });

  // The mobile message panel starts this read on first intersection. A
  // navigation while WebKit is still reading it can look like a CORS failure.
  const [news, publicLeaseResponse] = await Promise.all([
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === "/api/resources/data" && url.searchParams.get("resource") === "home.official-news";
    }),
    page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/resources/leases"),
    (async () => {
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      // Streaming SSR can briefly leave a hidden copy of the page in the DOM.
      await page.getByRole("heading", { level: 1, name: "内战组局", exact: true }).waitFor();
      await page.getByRole("link", { name: "登录", exact: true }).waitFor();
      await page.waitForFunction(() => document.querySelectorAll("#arena-title").length === 1);
      if (profile.prefix === "/m") await page.getByRole("button", { name: "消息", exact: true }).click();
      const heading = page.getByRole("heading", { name: "演武公告", exact: true });
      await heading.waitFor();
      await heading.scrollIntoViewIfNeeded();
    })(),
  ]);
  assert.equal(news.status(), 200);
  await news.json();
  await page.getByText("正在读取资讯…", { exact: true }).waitFor({ state: "hidden" });
  const publicLease = (await publicLeaseResponse.json()).lease;
  assert.equal(publicLease.page, "home");
  assert.equal(publicLease.userId, null, "anonymous homepage must receive a public resource lease");

  await login(page, profile.prefix);
  const waitForLease = () => page.waitForResponse(response => response.request().method() === "POST"
    && new URL(response.url()).pathname === "/api/resources/leases");
  const [lobbyReady] = await Promise.all([
    waitForLease(),
    page.goto(`${baseUrl}${profile.prefix}/tournaments`, { waitUntil: "domcontentloaded" }),
  ]);
  assert.equal((await lobbyReady.json()).lease?.page, "tournaments");
  await page.waitForURL((url) => url.pathname === `${profile.prefix}/tournaments`);
  await page.getByRole("heading", { name: "赛事大厅" }).waitFor();
  await page.getByRole("button", { name: "打开用户菜单" }).waitFor();

  const [privateLeaseResponse] = await Promise.all([waitForLease(), page.reload({ waitUntil: "domcontentloaded" })]);
  await page.getByRole("heading", { name: "赛事大厅" }).waitFor();
  await page.waitForFunction(() => !document.body.textContent?.includes("页面资源加载失败"));
  const expiredLease = (await privateLeaseResponse.json()).lease?.id;
  assert.ok(expiredLease, "authenticated tournament page must receive a private lease");
  const releaseStatus = await page.evaluate(async (leaseId) => {
    const response = await fetch("/api/resources/leases", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ leaseId }),
    });
    return response.status;
  }, expiredLease);
  assert.equal(releaseStatus, 200);
  const [recoveredLeaseResponse] = await Promise.all([
    waitForLease(),
    page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))),
  ]);
  const recoveredLeaseBody = await recoveredLeaseResponse.json();
  assert.equal(recoveredLeaseResponse.status(), 200,
    `${profile.name} lease restoration failed (${recoveredLeaseBody.code || "unknown"})`);
  assert.equal(recoveredLeaseBody.lease?.page, "tournaments");
  assert.notEqual(recoveredLeaseBody.lease?.id, expiredLease);
  await page.waitForFunction(() => !document.body.textContent?.includes("正在重新连接"));
  await page.getByRole("button", { name: "打开用户菜单" }).waitFor();
  const logoutLease = recoveredLeaseBody.lease.id;

  await page.getByRole("button", { name: "打开用户菜单" }).click();
  await page.getByRole("button", { name: "退出登录" }).click();
  await page.waitForURL((url) => url.pathname === `${profile.prefix}/login`);
  await page.locator("#username").waitFor({ state: "visible" });
  const afterLogout = await context.request.get(`${baseUrl}/api/auth/me`);
  assert.equal((await afterLogout.json()).user, null, "logout must invalidate the browser session");
  await assertPrivateDenied(context.request, logoutLease);
  const protectedPage = await context.request.get(`${baseUrl}${profile.prefix}/me?tab=history`, { maxRedirects: 0 });
  assert.equal(protectedPage.status(), 307);
  // Local Next can serialize a same-origin Location as a relative reference.
  const location = protectedPage.headers().location;
  assert.ok(location, "protected pages must redirect to login");
  const destination = new URL(location, protectedPage.url());
  assert.equal(destination.origin, baseUrl);
  assert.equal(destination.pathname, profile.prefix + "/login");
  assert.equal(destination.searchParams.get("redirect"), profile.prefix + "/me?tab=history");

  await login(page, profile.prefix);
  const afterRelogin = await context.request.get(`${baseUrl}/api/auth/me`);
  assert.equal((await afterRelogin.json()).user?.username, username, "re-login must establish a fresh session");
  await changeRecoveryQuestion(page, context);
  const revokedLease = await acquirePrivate(context.request);
  assert.equal((await context.request.get(`${baseUrl}/api/resources/data`, { params: { leaseId: revokedLease, resource: "tournaments.lobby" } })).status(), 200);
  const revoke = () => prisma.user.update({ where: { id: fixture.id }, data: { sessionVersion: { increment: 1 } } });
  if (profile.name === "chromium-desktop" && process.env.E2E_ISOLATED_MEDIA === "1") {
    await rejectUnknownFields(context.request);
    const screenshotSizes = await exerciseImageUploads(context.request, fixture.id);
    await exerciseUploadAndRevocation(context, fixture.id, revoke, screenshotSizes);
  } else {
    await revoke();
  }
  assert.equal((await (await context.request.get(`${baseUrl}/api/auth/me`)).json()).user, null, "old sessionVersion must fail closed");
  await assertPrivateDenied(context.request, revokedLease);

  // Real login response with its cookie deliberately lost in transit. All auth
  // handlers and the follow-up /me request remain real, in separate cookie jars.
  const missing = await browser.newContext({ ...profile.options, reducedMotion: "reduce", ignoreHTTPSErrors: true });
  const transport = await request.newContext({ ignoreHTTPSErrors: true });
  try {
    const missingPage = await missing.newPage();
    await missingPage.route("**/api/auth/login", async (route) => {
      const response = await transport.post(route.request().url(), { data: route.request().postData(), headers: { "Content-Type": "application/json" } });
      assert.equal(response.status(), 200);
      const headers = { ...response.headers() };
      delete headers["set-cookie"];
      delete headers["content-encoding"];
      delete headers["content-length"];
      await route.fulfill({ status: response.status(), headers, body: await response.body() });
    });
    await missingPage.goto(`${baseUrl}${profile.prefix}/login`);
    await missingPage.locator("#username").fill(username);
    await missingPage.locator("#password").fill(password);
    await missingPage.getByRole("button", { name: "登录", exact: true }).click();
    await missingPage.getByText("账号密码已验证，但登录状态未能保存。", { exact: false }).waitFor();
    assert.equal(new URL(missingPage.url()).pathname, `${profile.prefix}/login`);
    assert.ok(!(await missing.cookies()).some((cookie) => cookie.name === "wzyt_session"));
  } finally { await missing.close(); await transport.dispose(); }
  assert.deepEqual(browserErrors, []);
  await context.close();
} finally {
  await browser?.close();
  await prisma.combatPost.deleteMany({ where: { authorId: fixture.id } });
  await prisma.mediaUploadUsage.deleteMany({ where: { userId: fixture.id } });
  await prisma.user.deleteMany({ where: { username, id: fixture.id } });
  await prisma.authRateLimit.deleteMany({ where: { scope: "login_account", keyHash: createHash("sha256").update(`login_account:${username}`).digest("hex") } });
}
console.log(`${profile.name}: ${new URL(baseUrl).protocol === "https:" ? "HTTPS proxy" : "local HTTP"}, public home, query return, Secure Cookie, refresh, lease recovery, logout, re-login, revoked version and lost cookie passed.`);
}
} finally { await prisma.$disconnect(); }

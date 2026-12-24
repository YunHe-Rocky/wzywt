import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const { CI_LAN_ORIGIN: origin, CI_LEGACY_MEDIA: root } = process.env;
if (process.env.GITHUB_ACTIONS !== "true" || !root || !origin || !/^http:\/\/\d+\.\d+\.\d+\.\d+:18001$/.test(origin)) {
  throw new Error("Requires the disposable container CI project");
}
// Run after the desktop, mobile and WeChat probes have left the default
// 30 RPS / 30 burst admission window. Every response is still checked once.
await delay(1000);
const fixture = join(root, "fixture.json");
assert.equal(statSync(fixture).mode & 0o077, 0);
const { username, password, id } = JSON.parse(readFileSync(fixture, "utf8"));
const avatarPath = "/api/avatars/999_1.webp";
const moviePath = "/api/combat-posts/" + id + "/video";
const get = (path, headers = {}) => fetch(origin + path, { redirect: "error", signal: AbortSignal.timeout(10000), headers });

for (const path of [avatarPath, moviePath]) {
  const rejected = await get(path, { Cookie: "wzyt_session=invalid" });
  assert.equal(rejected.status, 401, path + " must verify a session before reading storage");
  await rejected.arrayBuffer();
}
const login = await fetch(origin + "/api/auth/login", {
  method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
  headers: { Origin: origin, "Content-Type": "application/json" },
  body: JSON.stringify({ username, password }),
});
assert.equal(login.status, 200, "original credentials should authenticate on the restored LAN service");
assert.equal((await login.json()).id, 999);
const session = login.headers.getSetCookie().find(value => value.startsWith("wzyt_session="));
assert.ok(session && /;\s*HttpOnly/i.test(session) && /;\s*SameSite=Lax/i.test(session) && !/;\s*Secure/i.test(session));
const Cookie = session.split(";")[0];

const avatar = await get(avatarPath, { Cookie });
assert.equal(avatar.status, 200);
assert.match(avatar.headers.get("cache-control"), /private.*no-store/);
assert.equal(avatar.headers.get("content-type"), "image/webp");
assert.ok(Buffer.from(await avatar.arrayBuffer()).equals(readFileSync(join(root, "avatars/999_1.webp"))));

// Bound the fixture. The runner compares actual HTTP payloads at both ends
// and at a nonzero offset, including the suffix range used by mobile players.
const input = join(root, "media/post-videos/2026/12/ab-cd.mp4");
assert.ok(statSync(input).size < 32 * 1024 * 1024);
const bytes = readFileSync(input);
for (const [range, start, end] of [
  ["0-1023", 0, 1023],
  ["32768-36863", 32768, 36863],
  ["-512", bytes.length - 512, bytes.length - 1],
]) {
  const result = await get(moviePath, { Cookie, Range: "bytes=" + range });
  assert.equal(result.status, 206);
  assert.equal(result.headers.get("content-type"), "video/mp4");
  assert.equal(result.headers.get("content-range"), `bytes ${start}-${end}/${bytes.length}`);
  assert.ok(Buffer.from(await result.arrayBuffer()).equals(bytes.subarray(start, end + 1)), "unexpected video range " + range);
}
const invalid = await get(moviePath, { Cookie, Range: "bytes=" + bytes.length + "-" });
assert.equal(invalid.status, 416);
assert.equal(invalid.headers.get("content-range"), "bytes */" + bytes.length);
await invalid.arrayBuffer();
console.log("Restored LAN login, private avatar, three MP4 ranges and out-of-bounds rejection passed.");

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { assertViewportBounds } from "../support/viewport-bounds.mjs";

const base = process.env.E2E_BASE_URL || "http://localhost:8001";
const artifacts = process.env.E2E_ARTIFACTS_DIR;
const roomName = "周五老友局";
const names = ["星河", "阿树", "十七", "南风", "小满", "听雨", "北辰", "明月", "青川", "云岫"];
const deadline = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

async function captureRoom(page, state, mobile) {
  if (!artifacts) return;
  const viewport = page.viewportSize();
  await mkdir(artifacts, { recursive: true });
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.fonts.ready);
  const filename = `room-${state}-${mobile ? "mobile" : "desktop"}.png`;
  await page.screenshot({ path: path.join(artifacts, filename), animations: "disabled" });
  if (mobile) await page.setViewportSize(viewport);
}
const browser = await chromium.launch({ headless: true, executablePath: process.env.E2E_BROWSER_PATH || undefined });
try {
  for (const width of [1280, 320]) {
    const mobile = width === 320;
    const prefix = mobile ? "/m" : "";
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      userAgent: mobile ? "Mozilla/5.0 iPhone Mobile" : "Mozilla/5.0 Windows Chrome/140",
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: "reduce",
    });
    const user = { userId: 7, username: names[0], role: "user" };
    let failure = "missing";
    let authenticated = true;
    let splitRoom = false;
    let ownerId = 7;
    let seats = 10;
    let publishedSplit = false;
    let roomReads = 0;
    let pickReads = 0;
    let failPickRead = false;
    let writes = 0;
    let holdRoomRead;
    const pickWrites = [];
    const firstPick = Promise.withResolvers();
    const members = Array.from({ length: 10 }, (_, index) => ({
      userId: 7 + index,
      user: { id: 7 + index, username: names[index] },
      isTemporary: index === 9, isSpectator: false, tempName: index === 9 ? "补位选手" : null,
    }));
    const spectator = { userId: 17, user: { id: 17, username: "观众" }, isTemporary: false, isSpectator: true, tempName: null };
    const roles = ["top", "jungle", "mid", "adc", "support"];
    const split = {
      teamRed: members.slice(0, 5).map((member, index) => index === 0
        ? { userId: member.userId, roleType: "support", assignedRole: "top" }
        : { userId: member.userId, roleType: roles[index] }),
      teamBlue: members.slice(5).map((member, index) => ({ userId: member.userId, roleType: roles[index] })),
      playerDetails: members.map(member => ({ userId: member.userId, username: member.user.username })),
      strengthDiff: 0, preferenceScore: 50, isBeforeDeadline: true,
    };
    // APIs are completely mocked; this test never reads or mutates a database.
    await context.addCookies([{ name: "wzyt_session", value: "ui-fixture", url: base }]);
    await context.route("**/heroes/skins/**", route => route.fulfill({ path: "public/art/arena.webp", contentType: "image/webp" }));
    await context.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/auth/me") return route.fulfill({ json: { user: authenticated ? user : null } });
      if (path === "/api/equipment") return route.fulfill({ json: ["破军", "影刃"].map((name, index) => ({
        id: 123 + index, name, tags: ["物理"], stats: [], meta: { tier: 3, price: 2000, imageUrl: "/art/arena.webp" },
      })) });
      if (path === "/api/resources/leases" && route.request().method() === "POST") {
        const heroes = [{ id: 154, name: "花木兰", roleType: "top" }, { id: 171, name: "张飞", roleType: "support" }];
        return route.fulfill({ json: { lease: { id: "room-heroes", userId: user.userId }, immediate: { "heroes.list": { data: heroes, version: "1" } } } });
      }
      if (path.startsWith("/api/tournaments/101") && route.request().method() !== "GET") writes++;
      if (path === "/api/tournaments/101/picks") {
        if (route.request().method() === "PUT") {
          pickWrites.push(route.request().postDataJSON());
          if (pickWrites.length === 1) await firstPick.promise;
          return route.fulfill({ json: { ok: true } });
        }
        pickReads++;
        if (failPickRead) return route.fulfill({ status: 503, json: { error: "阵容读取失败" } });
        return route.fulfill({ json: { picks: [{ userId: 7, heroId: 154, heroName: "花木兰", equipJson: [] }] } });
      }
      if (path === "/api/tournaments/101/split") return route.fulfill({ json: split });
      if (path === "/api/tournaments/101") {
        roomReads++;
        if (holdRoomRead) await holdRoomRead;
        if (failure === "missing") return route.fulfill({ status: 404, json: { error: "赛事不存在" } });
        if (failure === "forbidden") return route.fulfill({ status: 403, json: { error: "你不在该赛事中" } });
        if (failure === "offline") return route.abort("failed");
        return route.fulfill({ json: {
          tournament: {
            id: 101, name: roomName, code: "628319", deadline,
            status: publishedSplit ? "completed" : splitRoom && seats === 10 ? "locked" : "recruiting", isPublic: true,
            players: splitRoom ? [...members.slice(0, seats - 1), members[9], spectator] : [],
            admins: splitRoom ? [{ userId: ownerId, role: "owner", user: members.find(m => m.userId === ownerId).user }] : [],
            applications: [],
          },
          splitResult: publishedSplit ? split : null,
        } });
      }
      return route.fulfill({ json: {} });
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${base}${prefix}/tournaments/101?tab=players`);
    await page.getByRole("alert").getByText("赛事不存在", { exact: true }).waitFor();
    assert.equal(await page.getByRole("link", { name: "返回战场列表" }).getAttribute("href"), `${prefix}/tournaments`);
    await assertViewportBounds(page, "tournament-missing");

    failure = "forbidden";
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await page.getByRole("alert").getByText("你不在该赛事中", { exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, `${prefix}/tournaments/101`, "403 must display permission failure without redirecting a signed-in user to login");
    failure = "offline";
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await page.getByRole("alert").getByText("网络连接失败，请稍后重试", { exact: true }).waitFor();
    await assertViewportBounds(page, "tournament-offline");

    failure = "none";
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await page.getByRole("heading", { name: roomName, exact: true }).waitFor();
    assert.equal(await page.getByRole("heading", { name: "暂时无法进入战场", exact: true }).count(), 0, "successful retry must replace the error state");
    assert.equal(await page.locator(".room-waiting").count(), 0, "visitors have no registered seat");
    assert.equal(await page.getByRole("group", { name: "选择分路" }).count(), 0);
    assert.equal(pickReads, 0, "public room previews do not request player picks");

    splitRoom = true;
    ownerId = 8;
    seats = 9;
    await page.clock.install();
    await page.reload();
    const waiting = page.locator(".room-waiting");
    await waiting.getByRole("heading", { name: "还差 1 人到齐" }).waitFor();
    const seatsList = page.getByRole("list", { name: "参战席位" });
    assert.equal(await seatsList.getByRole("listitem").count(), 10);
    assert.equal(await seatsList.getByText("空位", { exact: true }).count(), 1);
    await seatsList.getByText("补位选手", { exact: true }).waitFor();
    await page.getByRole("list", { name: "观战成员" }).getByText("观众", { exact: true }).waitFor();
    await assertViewportBounds(page, "tournament-waiting");
    await captureRoom(page, "waiting", mobile);

    failure = "offline";
    const failedPoll = page.waitForEvent("requestfailed", request => new URL(request.url()).pathname === "/api/tournaments/101");
    await page.clock.fastForward(16_000);
    await failedPoll;
    assert.equal(await waiting.isVisible(), true, "a transient refresh failure keeps the waiting room visible");
    failure = "none";
    seats = 10;
    await page.clock.fastForward(16_000);
    await waiting.getByRole("heading", { name: "人已到齐，等待分队" }).waitFor();
    assert.equal(await seatsList.getByText("空位", { exact: true }).count(), 0);

    const setVisibility = state => page.evaluate(value => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
    await setVisibility("hidden");
    const readsWhileHidden = roomReads;
    await page.clock.fastForward(45_000);
    assert.equal(roomReads, readsWhileHidden, "a hidden room sends no background reads");
    publishedSplit = true;
    await setVisibility("visible");
    const result = page.getByRole("region", { name: "我的分队结果" });
    await result.getByText("红队", { exact: true }).waitFor();
    await result.getByText("我的分路：对抗路", { exact: true }).waitFor();
    await captureRoom(page, "assigned", mobile);
    assert.equal(await waiting.count(), 0);
    const readsAtSplit = roomReads;
    await page.clock.fastForward(31_000);
    assert.equal(roomReads, readsAtSplit, "the waiting-room timer stops after assignment");
    assert.equal(writes, 0, "waiting never joins or splits a room");
    const myRosterEntry = page.locator(".room-member-name").filter({ hasText: names[0] }).locator("..");
    await myRosterEntry.getByText("对抗路", { exact: true }).waitFor();
    const map = page.getByRole("group", { name: "选择分路" });
    const matchup = page.locator("#room-lane-duel");
    const table = page.getByRole("table", { name: "完整分队结果" });
    const laneLabels = ["对抗路", "打野", "中路", "发育路", "游走"];
    assert.equal(await map.getByRole("button").count(), 5);
    assert.equal(await map.getByRole("button", { name: "对抗路" }).getAttribute("aria-pressed"), "true");
    await matchup.getByText("英雄 · 花木兰", { exact: true }).waitFor();
    for (const [index, label] of laneLabels.entries()) {
      const pin = map.getByRole("button", { name: label, exact: true });
      if (mobile) await pin.tap(); else await pin.click();
      assert.equal(await pin.getAttribute("aria-pressed"), "true");
      await matchup.getByRole("heading", { name: label + "对位", exact: true }).waitFor();
      await matchup.getByText(names[index], { exact: true }).waitFor();
      await matchup.getByText(index === 4 ? "补位选手" : names[index + 5], { exact: true }).waitFor();
      assert.equal(await table.locator("tbody tr").count(), 5, "every selection keeps the full roster visible");
      const target = await pin.boundingBox();
      assert.ok(target.width >= 44 && target.height >= 44, "map pins have full touch targets");
    }
    const lastPin = map.getByRole("button", { name: "游走" });
    await lastPin.focus();
    await lastPin.press("ArrowRight");
    const firstPin = map.getByRole("button", { name: "对抗路" });
    assert.ok(await firstPin.evaluate(node => node === document.activeElement));
    await matchup.getByRole("heading", { name: "对抗路对位" }).waitFor();
    await assertViewportBounds(page, "tournament-lane-matchup");
    assert.equal(writes, 0, "inspecting lanes is read-only");
    if (artifacts) {
      await page.evaluate(async () => {
        const image = new Image();
        image.src = "/images/tactic-map-source.jpg";
        await image.decode();
      });
      await page.locator(".room-matchup").screenshot({
        path: path.join(artifacts, `lineup-${mobile ? "mobile" : "desktop"}.png`), animations: "disabled",
      });
    }
    failPickRead = true;
    await page.getByRole("button", { name: "英雄阵容", exact: true }).click();
    const retryPicks = page.getByRole("button", { name: "重新加载阵容" });
    await retryPicks.waitFor();
    assert.equal(await page.getByRole("button", { name: "打开英雄列表" }).count(), 0, "failed reads cannot overwrite a saved build");
    failPickRead = false;
    await retryPicks.click();
    const myBuild = page.locator(".room-results .card").filter({ has: page.getByText(names[0], { exact: true }) });
    await myBuild.getByText("对抗路", { exact: true }).waitFor();
    await myBuild.getByRole("button", { name: "打开英雄列表" }).click();
    const options = page.getByRole("listbox", { name: "英雄候选列表" });
    await options.getByText("花木兰", { exact: true }).waitFor();
    assert.equal(await options.getByText("张飞", { exact: true }).count(), 0, "hero choices follow the assigned lane");

    // Exercise both sides, including a blue player without a saved pick.
    if (mobile) {
      user.userId = split.teamBlue[0].userId;
      await page.reload();
      await page.getByRole("button", { name: "英雄阵容", exact: true }).click();
      await page.getByRole("button", { name: "打开英雄列表" }).click();
    }
    const isPick = request => request.method() === "PUT" && new URL(request.url()).pathname === "/api/tournaments/101/picks";
    const firstWrite = page.waitForRequest(isPick);
    await options.getByText("花木兰", { exact: true }).click();
    await firstWrite;
    await page.getByRole("button", { name: "选择装备，第 1 格", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "选择装备" });
    await picker.waitFor();
    if (mobile) assert.equal(await picker.getByRole("searchbox").evaluate(node => node === document.activeElement), false);
    await assertViewportBounds(page, "room-equipment");
    await picker.getByRole("button", { name: /影刃/ }).click();
    await picker.getByRole("button", { name: /破军/ }).click();
    await picker.getByRole("button", { name: "完成" }).click();
    assert.equal(pickWrites.length, 1, "equipment updates wait until the hero write completes");
    const readsBeforeSwitch = pickReads;
    await page.getByRole("button", { name: "分队结果", exact: true }).click();
    await page.getByRole("button", { name: "英雄阵容", exact: true }).click();
    await page.getByText("正在读取本队阵容…", { exact: true }).waitFor();
    assert.equal(pickReads, readsBeforeSwitch, "switching tabs must not load stale picks during a write");
    const saved = page.waitForResponse(response => isPick(response.request()) && response.request().postDataJSON().equipIds.length > 0);
    firstPick.resolve();
    await saved;
    await page.getByRole("button", { name: "打开英雄列表" }).waitFor();
    assert.equal(pickReads, readsBeforeSwitch + 1, "the active tab reloads after the final save");
    const pick = { targetUserId: user.userId, team: mobile ? "blue" : "red", roleType: "top", heroId: 154 };
    assert.deepEqual(pickWrites, [{ ...pick, equipIds: [] }, { ...pick, equipIds: [124, 123] }],
      "save the final slots in selection order for the assigned team and lane");

    publishedSplit = false;
    user.userId = spectator.userId;
    await page.reload();
    await page.getByRole("heading", { name: roomName }).waitFor();
    assert.equal(await waiting.count(), 0, "spectators have no registered seat");
    user.userId = 7;
    ownerId = 7;
    await page.reload();
    await waiting.getByRole("heading", { name: "人已到齐，可以分队" }).waitFor();
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    const draft = page.getByRole("textbox", { name: "房间公告" });
    await draft.fill("编辑中的公告");
    const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === "/api/tournaments/101");
    await page.clock.fastForward(16_000);
    await refreshed;
    assert.equal(await draft.inputValue(), "编辑中的公告", "a roster refresh preserves the local announcement draft");
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await page.getByRole("button", { name: "移除补位", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "踢出", exact: true }).count(), 9);
    let releaseRead;
    holdRoomRead = new Promise(resolve => { releaseRead = resolve; });
    const slowRead = page.waitForRequest(request => new URL(request.url()).pathname === "/api/tournaments/101");
    await page.clock.fastForward(16_000);
    await slowRead;
    await setVisibility("visible");
    const abortedRead = page.waitForEvent("requestfailed", request => new URL(request.url()).pathname === "/api/tournaments/101");
    await page.getByRole("button", { name: "分队 (10/10)", exact: true }).click();
    await page.getByText("已分队", { exact: true }).first().waitFor();
    releaseRead();
    holdRoomRead = undefined;
    await abortedRead;
    assert.equal(await page.getByText("满员已截止", { exact: true }).count(), 0, "successful split must update the room status immediately without refreshing");
    assert.equal(await page.getByRole("button", { name: "移除补位", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "踢出", exact: true }).count(), 1, "only the spectator can be removed after the split");

    authenticated = false;
    await page.goto(`${base}${prefix}/tournaments/101?tab=players`);
    await page.waitForURL((url) => url.pathname === `${prefix}/login`);
    assert.equal(new URL(page.url()).searchParams.get("redirect"), `${prefix}/tournaments/101?tab=players`);
    assert.deepEqual(errors, [], `no uncaught browser errors at ${width}px`);
    await context.close();
    console.log(`Tournament waiting, split, retry and login boundaries passed at ${width}px.`);
  }
} finally {
  await browser.close();
}

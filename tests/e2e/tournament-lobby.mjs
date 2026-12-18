import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { assertViewportBounds } from "../support/viewport-bounds.mjs";

const base = process.env.E2E_BASE_URL || "http://localhost:8001";
const artifacts = process.env.E2E_ARTIFACTS_DIR;
const browser = await chromium.launch({ headless: true, executablePath: process.env.E2E_BROWSER_PATH || undefined });
const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
const past = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

function room(id, name, code, seats, status = "recruiting", deadline = future) {
  return { id, name, code, status, deadline, admins: [], _count: { players: seats } };
}
const open = room(101, "周五好友内战", "028319", 7);
const training = room(102, "五路练兵 · 排位搭子集结", "519826", 6);
const full = room(103, "老朋友的周末局", "372610", 10);
const expired = room(104, "河道争夺练习赛", "314159", 8, "recruiting", past);
const mine = room(201, "高地前的最后一波", "014269", 10, "completed", past);
const invite = room(202, "好友约战", "T8B09A", 3);
const nextPageRoom = room(105, "这是用来验证手机换行的很长的好友房间名称".repeat(2), "571926", 2);
const publicRooms = [full, open, training, expired];
const createdId = 302;
const user = { id: 7, userId: 7, username: "星河", role: "user" };
const button = (container, name) => container.getByRole("button", { name, exact: true });

async function completeLogin(page) {
  await page.getByRole("heading", { name: "登录", exact: true }).waitFor();
  await page.getByLabel("召唤师名称", { exact: true }).fill(user.username);
  await page.getByLabel("密码", { exact: true }).fill("home-room-fixture");
  await button(page, "登录").click();
}

async function pasteCode(input, text) {
  const prevented = await input.evaluate((node, clipboardText) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", clipboardText);
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData });
    node.dispatchEvent(event);
    return event.defaultPrevented;
  }, text);
  assert.ok(prevented, "the browser must not truncate the original clipboard text to six characters");
}

// Use the browser's actual paste command, before a single-line input strips newlines and applies maxLength.
async function pasteClipboard(input, text) {
  const page = input.page();
  if (text !== undefined) {
    await page.evaluate(value => {
      const source = document.createElement("textarea");
      source.id = "fixture-copy-source";
      source.value = value;
      document.body.append(source);
      source.focus();
      source.select();
    }, text);
    await page.keyboard.press("ControlOrMeta+c");
    await page.locator("#fixture-copy-source").evaluate(node => node.remove());
  }
  await input.focus();
  await page.keyboard.press("ControlOrMeta+v");
}

async function run(width, mobile) {
  const prefix = mobile ? "/m" : "";
  const homePath = prefix || "/";
  const lobbyPath = prefix + "/tournaments";
  const context = await browser.newContext({
    viewport: { width, height: mobile ? 844 : 960 }, locale: "zh-CN",
    userAgent: mobile ? "Mozilla/5.0 iPhone Mobile" : "Mozilla/5.0 Windows Chrome/140",
    isMobile: mobile, hasTouch: mobile, reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const errors = [];
  const previewCodes = [], joined = [], created = [], cursors = [];
  let newsReads = 0, sessionReads = 0, busyAt = 0, failSession = false;
  let signedIn = true, lobbyState = "rooms", denyPreview = false, leases = 0, guestListings = 0;
  const lobbyPayload = () => ({
    tournaments: lobbyState === "empty" ? [] : [mine],
    publicTournaments: lobbyState === "empty" ? [] : publicRooms,
    nextCursors: { tournaments: null, publicTournaments: lobbyState === "empty" ? null : expired.id },
  });
  page.on("pageerror", error => errors.push(error.message));
  await context.addCookies([{ name: "wzyt_session", value: "ui-fixture", url: base }]);
  // All API requests stay within the fixture, including room writes.
  await context.route("**/api/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const respond = (json, status = 200) => route.fulfill({ status, json });
    if (url.pathname === "/api/auth/me") {
      sessionReads++;
      if (failSession) return respond({ code: "RESOURCE_BUSY" }, 503);
      return respond({ user: signedIn ? user : null });
    }
    if (url.pathname === "/api/auth/login") {
      signedIn = true;
      return respond({ id: user.id, username: user.username });
    }
    if (url.pathname === "/api/tournaments/public") {
      guestListings++;
      return respond({ tournaments: [open] });
    }
    if (url.pathname === "/api/resources/leases" && request.method() === "POST") {
      const resourcePage = request.postDataJSON().page;
      if (resourcePage === "home") return respond({
        lease: { id: "home", userId: signedIn ? user.userId : null },
        immediate: {
          "home.public-tournaments": { data: [{ ...open, announcement: "八点开局，人齐喊一声。" }, { ...training, announcement: "练分路，打两局再散。" }, full, expired], version: "home-rooms" },
          "home.announcements": { data: [], version: "home-announcements" },
        },
      });
      if (resourcePage !== "tournaments") return respond({ lease: { id: "other", userId: null }, immediate: {} });
      leases++;
      if (lobbyState === "busy") {
        lobbyState = "empty";
        busyAt = Date.now();
        return route.fulfill({ status: 503, headers: { "Retry-After": "1" }, json: { code: "RESOURCE_BUSY" } });
      }
      if (lobbyState === "error") return respond({ error: "房间列表暂时不可用" }, 503);
      return respond({
        lease: { id: "lobby", userId: user.userId },
        immediate: { "tournaments.lobby": { data: lobbyPayload(), version: "lobby-fixture" } },
      });
    }
    if (url.pathname === "/api/resources/data") {
      if (url.searchParams.get("leaseId") === "home") {
        newsReads++;
        return respond({ data: [], version: "home-news" });
      }
      return respond({ data: lobbyPayload(), version: "lobby-fixture" });
    }
    if (url.pathname === "/api/tournaments" && request.method() === "GET") {
      cursors.push(url.searchParams.get("publicTournamentCursor"));
      return respond({ publicTournaments: [nextPageRoom], nextCursors: { publicTournaments: null } });
    }
    if (url.pathname === "/api/tournaments" && request.method() === "POST") {
      created.push(request.postDataJSON());
      return respond({ tournament: { id: createdId } }, 201);
    }
    if (url.pathname === "/api/tournaments/join-by-code") {
      const { code } = request.postDataJSON();
      previewCodes.push(code);
      if (!signedIn) return respond({ error: "请先登录" }, 401);
      const found = [...publicRooms, mine, invite].find(item => item.code === code);
      if (!found) return respond({ error: "未找到这个房间" }, 404);
      return respond({
        room: { ...found, playerCount: found._count.players, isPublic: found.id !== invite.id, announcement: "进房后请先确认自己的分路偏好。" },
        existing: found.id === mine.id, canJoin: found.id !== mine.id && !denyPreview,
        unavailableReason: denyPreview ? "房间已满" : null,
      });
    }
    const join = /^\/api\/tournaments\/(\d+)\/join$/.exec(url.pathname);
    if (join && request.method() === "POST") {
      if (Number(join[1]) === invite.id) assert.equal(request.postDataJSON().code, invite.code, "private joins must present the invite code");
      joined.push(Number(join[1]));
      return respond({ ok: true });
    }
    if (/^\/api\/tournaments\/\d+$/.test(url.pathname)) {
      const id = Number(url.pathname.split("/").at(-1));
      const found = [...publicRooms, mine, invite].find(item => item.id === id) || room(id, created.at(-1)?.name || "", "611223", 1);
      const players = id === mine.id || joined.includes(id) ? [{ userId: user.userId, user, isSpectator: false }] : [];
      return respond({ tournament: { ...found, players, playerCount: found._count.players, admins: [], applications: [], isPublic: id !== invite.id }, splitResult: null });
    }
    return respond({});
  });
  const getRow = item => page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: item.name, exact: true }) });
  const visit = (suffix = "") => page.goto(base + lobbyPath + suffix);
  try {
    await visit();
    const openRow = getRow(open);
    await openRow.waitFor();
    assert.equal(sessionReads, 1, "header and lobby share one concurrent session read");
    const contrast = await page.getByRole("button", { name: "打开用户菜单" }).locator('[role="img"]').evaluate(label => {
      const box = getComputedStyle(label.parentElement);
      function luminance(rgb) {
        const [r, g, b] = rgb.match(/\d+/g).slice(0, 3).map(Number).map(value => {
          const channel = value / 255;
          return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
        });
        return .2126 * r + .7152 * g + .0722 * b;
      }
      const foreground = luminance(box.color), background = luminance(box.backgroundColor);
      return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
    });
    assert.ok(contrast >= 4.5, "account initials must be legible on the dark masthead");
    const publicList = page.getByRole("region", { name: "公开房间" });
    const myList = page.getByRole("region", { name: "我的房间" });
    assert.deepEqual(await publicList.getByRole("heading", { level: 3 }).allTextContents(), [open, training, full, expired].map(item => item.name));
    assert.deepEqual(await myList.getByRole("heading", { level: 3 }).allTextContents(), [mine.name]);
    await openRow.getByText(/还差\s*3\s*人/).waitFor();
    await getRow(full).getByText("已满员", { exact: true }).waitFor();
    await getRow(expired).getByText("报名已截止", { exact: true }).waitFor();
    for (const item of [full, expired]) {
      assert.equal(await button(getRow(item), "加入房间").count(), 0);
      assert.equal(await getRow(item).getByRole("link", { name: "查看房间" }).getAttribute("href"), lobbyPath + "/" + item.id);
    }
    assert.equal(await getRow(mine).getByRole("link", { name: "进入房间" }).getAttribute("href"), lobbyPath + "/" + mine.id);
    const headings = await page.locator(".tournament-lobby h1, .lobby-room-title").evaluateAll(nodes =>
      nodes.map(node => getComputedStyle(node).fontFamily));
    assert.ok(headings.every(family => family.startsWith("system-ui")), "lobby headings use the system sans-serif");
    assert.equal(await openRow.locator(".lobby-occupancy strong").evaluate(node => getComputedStyle(node).fontVariantNumeric),
      "tabular-nums", "room capacities align consistently");
    await assertViewportBounds(page, "tournament-lobby");
    if (artifacts) {
      await mkdir(artifacts, { recursive: true });
      await page.screenshot({ path: path.join(artifacts, "lobby-" + (mobile ? "mobile" : "desktop") + ".png"), fullPage: true });
      if (mobile) await page.screenshot({ path: path.join(artifacts, "lobby-mobile-viewport.png") });
    }

    const party = publicList.getByRole("radiogroup", { name: /同行人数/ });
    const searchToggle = button(publicList, "搜索公开房间");
    await searchToggle.click();
    const searchRooms = publicList.getByRole("searchbox");
    await searchRooms.fill(training.name);
    assert.deepEqual(await publicList.getByRole("heading", { level: 3 }).allTextContents(), [training.name]);
    await searchRooms.fill("#" + open.code);
    assert.deepEqual(await publicList.getByRole("heading", { level: 3 }).allTextContents(), [open.name]);
    assert.deepEqual(await myList.getByRole("heading", { level: 3 }).allTextContents(), [mine.name]);
    await searchRooms.press("Escape");
    assert.ok(await searchToggle.evaluate(el => el === document.activeElement));
    assert.equal(await publicList.getByRole("listitem").count(), 4);
    const choose = size => party.getByRole("radio", { name: size ? size + " 人" : "不限", exact: true });
    await choose(1).check();
    assert.deepEqual(await publicList.getByRole("heading", { level: 3 }).allTextContents(), [open.name, training.name]);
    await choose(3).check();
    await openRow.getByText("正好坐满", { exact: true }).waitFor();
    await choose(3).press("ArrowRight");
    assert.ok(await choose(4).isChecked());
    assert.deepEqual(await publicList.getByRole("heading", { level: 3 }).allTextContents(), [training.name]);
    await choose(5).check();
    await publicList.getByText("暂未找到可容纳 5 人的房间").waitFor();
    await publicList.getByRole("status").filter({ hasText: "已载入 4 间 · 0 间符合" }).waitFor();
    assert.deepEqual(await myList.getByRole("heading", { level: 3 }).allTextContents(), [mine.name]);
    await page.reload();
    await publicList.getByText("暂未找到可容纳 5 人的房间").waitFor();
    assert.ok(await choose(5).isChecked());
    await button(page, "加载更多公开房间").click();
    await getRow(nextPageRoom).waitFor();
    await publicList.getByRole("status").filter({ hasText: "已载入 5 间 · 1 间符合" }).waitFor();
    await getRow(nextPageRoom).getByText("同行入座后余 3 席").waitFor();
    await choose(0).check();
    assert.equal(await publicList.getByRole("listitem").count(), 5);
    assert.deepEqual(cursors, [String(expired.id)]);
    await button(page, "加载更多公开房间").waitFor({ state: "detached" });
    if (mobile) await page.setViewportSize({ width: 320, height: 720 });
    await assertViewportBounds(page, "tournament-lobby-long-name");
    for (const option of await party.getByRole("radio").all()) {
      const box = await option.boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44, "every party size can be selected by touch");
    }
    const titleSize = await getRow(nextPageRoom).getByRole("heading").evaluate(heading => ({
      width: heading.clientWidth, height: heading.clientHeight,
      contentWidth: heading.scrollWidth, contentHeight: heading.scrollHeight,
    }));
    assert.ok(titleSize.contentWidth <= titleSize.width + 1 && titleSize.contentHeight <= titleSize.height + 1,
      `the entire room name fits in its row: ${JSON.stringify(titleSize)}`);

    await button(openRow, "加入房间").click();
    const preview = page.getByRole("dialog", { name: open.name });
    await preview.getByText("进房后请先确认自己的分路偏好。").waitFor();
    assert.deepEqual(previewCodes, [open.code]);
    assert.deepEqual(joined, [], "viewing a room must not register the player");
    await button(preview, "取消").click();

    // Availability can change after the lobby is loaded. The preview is authoritative.
    denyPreview = true;
    const codeInput = page.getByRole("textbox", { name: "6 位房间号" });
    assert.equal(await codeInput.getAttribute("inputmode"), "text", "codes can include letters on the mobile keyboard");
    const beforeLobbyPaste = previewCodes.length;
    await pasteClipboard(codeInput, "#A3F8K2");
    assert.equal(await codeInput.inputValue(), "A3F8K2");
    await pasteClipboard(codeInput, "周末内战\r\n房间号：#" + open.code + "\r\nhttp://192.168.1.2:8001/tournaments/" + open.id);
    assert.equal(await codeInput.inputValue(), open.code);
    await pasteClipboard(codeInput, "#A3F8K2\n房间号：#" + invite.code);
    await page.getByRole("alert").filter({ hasText: "请粘贴一个" }).waitFor();
    assert.equal(await codeInput.inputValue(), open.code);
    assert.equal(previewCodes.length, beforeLobbyPaste, "pasting into the lobby never submits the form");
    await codeInput.press("Enter");
    await preview.getByText("房间已满").waitFor();
    assert.ok(await button(preview, "确认加入").isDisabled());
    await preview.press("Escape");
    denyPreview = false;
    await codeInput.press("Enter");
    await button(preview, "确认加入").click();
    await page.waitForURL(url => url.pathname === lobbyPath + "/" + open.id);
    await page.getByRole("heading", { name: open.name, exact: true }).waitFor();
    assert.deepEqual(joined, [open.id], "exactly one write after confirmation");

    await visit();
    await codeInput.fill(mine.code);
    await button(page, "加入").click();
    await button(page.getByRole("dialog", { name: mine.name }), "进入房间").click();
    await page.waitForURL(url => url.pathname === lobbyPath + "/" + mine.id);
    await page.getByRole("heading", { name: mine.name, exact: true }).waitFor();
    assert.deepEqual(joined, [open.id], "opening an existing membership must not join again");

    await visit("#create-room");
    await page.getByRole("textbox", { name: "赛事名称" }).fill("五路集合");
    await button(page, "截止时间").click();
    const calendar = page.getByRole("dialog", { name: "设置报名截止时间" });
    await button(calendar, "下个月").click();
    await calendar.getByRole("button", { name: /月15日$/ }).click();
    await button(calendar, "使用此时间").click();
    await button(page, "更多").click();
    await page.getByRole("textbox", { name: "房间公告" }).fill("八点集合");
    await page.getByLabel("公开赛事", { exact: true }).click();
    await button(page, "创建").click();
    await page.waitForURL(url => url.pathname === lobbyPath + "/" + createdId);
    await page.getByRole("heading", { name: "五路集合", exact: true }).waitFor();
    assert.equal(created.length, 1);
    assert.equal(created[0].name, "五路集合");
    assert.equal(created[0].announcement, "八点集合");
    assert.equal(created[0].isPublic, false);
    assert.ok(Date.parse(created[0].deadline) > Date.now());

    failSession = true;
    const previousLeases = leases;
    await visit();
    await page.getByRole("alert").filter({ hasText: "未能确认登录状态" }).waitFor();
    assert.equal(leases, previousLeases, "unverified sessions must not open the private lobby");
    assert.equal(new URL(page.url()).pathname, lobbyPath);
    failSession = false;
    await button(page, "重新连接").click();
    await openRow.waitFor();
    assert.equal(leases, previousLeases + 1);

    lobbyState = "busy";
    const beforeBusy = leases;
    await visit();
    await page.getByText("暂无公开房间").waitFor();
    assert.equal(leases, beforeBusy + 2, "busy admission recovers automatically without duplicate leases");
    assert.ok(Date.now() - busyAt >= 950, "recovery observes Retry-After");

    lobbyState = "error";
    await visit();
    await page.getByText("房间列表暂时不可用").waitFor();
    lobbyState = "empty";
    await button(page, "重试").click();
    await page.getByText("暂无公开房间").waitFor();
    await page.getByText("你还没有加入房间").waitFor();
    signedIn = false;
    const leasesBeforeLogout = leases;
    await visit("?from=home#join-room");
    const login = page.getByRole("link", { name: "登录并进入" });
    await login.and(page.locator('a[href*="%23join-room"]')).waitFor();
    const loginUrl = new URL(await login.getAttribute("href"), base);
    assert.equal(loginUrl.pathname, prefix + "/login");
    assert.equal(loginUrl.searchParams.get("redirect"), lobbyPath + "?from=home#join-room");
    const guestRoom = getRow(open);
    await guestRoom.waitFor();
    const guestJoin = new URL(await guestRoom.getByRole("link", { name: "登录报名" }).getAttribute("href"), base);
    assert.equal(guestJoin.pathname, prefix + "/login");
    assert.equal(guestJoin.searchParams.get("redirect"), lobbyPath + "/" + open.id);
    assert.ok(guestListings > 0, "guest rows come from the public listing");
    assert.equal(await page.getByRole("region", { name: "我的房间" }).count(), 0);
    assert.equal(leases, leasesBeforeLogout, "guests must not request private lobby resources");
    if (mobile) await page.setViewportSize({ width, height: 844 });
    await page.goto(base + homePath + "?from=invite");
    const homeCode = page.getByRole("textbox", { name: "房间号", exact: true });
    const enter = button(page, "进房");
    const homeList = page.getByRole("region", { name: "公开房间" });
    const homeParty = homeList.getByRole("radiogroup", { name: /同行人数/ });
    await homeParty.waitFor();
    await homeList.getByRole("status").filter({ hasText: "2 间可报 · 7 个空位" }).waitFor();
    await assertViewportBounds(page, "home-hall");
    if (artifacts) await page.screenshot({ path: path.join(artifacts, `home-screen-${width}.png`) });
    if (mobile) {
      const priorNewsReads = newsReads;
      await page.waitForLoadState("networkidle");
      assert.equal(newsReads, priorNewsReads, "hidden news does not consume a request");
      await Promise.all([
        page.waitForResponse(response => new URL(response.url()).searchParams.get("resource") === "home.official-news"),
        button(page, "消息").click(),
      ]);
      assert.equal(newsReads, priorNewsReads + 1, "the news loads on demand");
      await button(page, "房间").click();
      await page.setViewportSize({ width: 320, height: 720 });
      await assertViewportBounds(page, "home-narrow");
      await page.setViewportSize({ width, height: 844 });
    }
    await homeParty.getByRole("radio", { name: "4 人" }).check();
    assert.equal(await homeList.getByRole("article").count(), 1);
    await homeList.getByText("正好坐满").waitFor();
    await button(page, "找公开局").click();
    await button(page, "看席位").click();
    await homeList.getByText("参战席位", { exact: false }).waitFor();
    await button(page, "凭号进房").click();
    await homeParty.getByRole("radio", { name: "5 人" }).check();
    await button(page, "清除人数筛选").click();
    assert.equal(await homeList.getByRole("article").count(), 4);
    const beforeGuestLookup = previewCodes.length;
    const seatToggle = page.getByRole("button", { name: new RegExp("查看" + training.name + "的席位") });
    await seatToggle.click();
    await button(page, "复制组队邀请").click();
    await page.getByText("组队邀请已复制，可以发给队友了", { exact: true }).waitFor();
    await pasteClipboard(homeCode);
    assert.equal(await homeCode.inputValue(), training.code, "the invite from the room card works when pasted in full");
    assert.equal(previewCodes.length, beforeGuestLookup);
    await homeCode.fill("12");
    await enter.click();
    await page.getByRole("alert").filter({ hasText: "6 位" }).waitFor();
    await pasteCode(homeCode, "#A3F8K2");
    assert.equal(await homeCode.inputValue(), "A3F8K2");
    await pasteCode(homeCode, "＃" + open.code);
    assert.equal(await homeCode.inputValue(), open.code);
    for (const malformed of [invite.code + " " + open.code, "房间号：" + invite.code + "，今晚开打"]) {
      await pasteCode(homeCode, malformed);
      await page.getByRole("alert").filter({ hasText: "请粘贴一个" }).waitFor();
      assert.equal(await homeCode.inputValue(), open.code);
    }
    await pasteCode(homeCode, " 房间号：＃" + invite.code + " ");
    assert.equal(await homeCode.inputValue(), invite.code);
    assert.equal(new URL(page.url()).pathname, homePath, "paste only fills the form");
    assert.equal(previewCodes.length, beforeGuestLookup);
    await enter.click();
    await page.waitForURL(url => url.pathname === prefix + "/login");
    assert.equal(new URL(page.url()).searchParams.get("redirect"), homePath + "?from=invite#join-room");
    assert.equal(previewCodes.length, beforeGuestLookup, "guest input stays in this tab until login");
    const registerLink = page.getByRole("link", { name: "没有账号？前往注册", exact: true });
    await registerLink.waitFor();
    if (artifacts) {
      await page.waitForLoadState("networkidle");
      await page.screenshot({ path: path.join(artifacts, `login-${mobile ? "mobile" : "desktop"}.png`), fullPage: true });
    }
    await registerLink.click();
    await page.getByRole("heading", { name: "注册", exact: true }).waitFor();
    await assertViewportBounds(page, "room-invite-registration");
    if (artifacts) {
      await page.waitForLoadState("networkidle");
      await page.screenshot({ path: path.join(artifacts, `register-${mobile ? "mobile" : "desktop"}.png`), fullPage: true });
    }
    await page.getByRole("link", { name: "已有账号？返回登录", exact: true }).click();
    await completeLogin(page);
    const privatePreview = page.getByRole("dialog", { name: invite.name });
    await privatePreview.waitFor();
    if (artifacts) await page.screenshot({ path: path.join(artifacts, `room-invite-${mobile ? "mobile" : "desktop"}.png`) });
    assert.equal(new URL(page.url()).pathname, homePath);
    assert.equal(new URL(page.url()).hash, "#join-room");
    assert.equal(await homeCode.inputValue(), invite.code);
    assert.deepEqual(previewCodes.slice(beforeGuestLookup), [invite.code]);
    assert.deepEqual(joined, [open.id], "login restores the preview without registering a player");
    await button(privatePreview, "取消").click();
    await page.reload();
    await enter.waitFor();
    await homeCode.fill("000000");
    await enter.click();
    await page.getByRole("alert").filter({ hasText: "未找到这个房间" }).waitFor();
    assert.deepEqual(previewCodes.slice(beforeGuestLookup), [invite.code, "000000"], "a consumed draft is not replayed");
    await homeCode.fill(invite.code);
    await enter.click();
    await button(privatePreview, "确认加入").evaluate(node => { node.click(); node.click(); });
    await page.waitForURL(url => url.pathname === lobbyPath + "/" + invite.id);
    await page.getByRole("heading", { name: /选手列表/ }).waitFor();
    assert.deepEqual(joined, [open.id, invite.id], "repeated confirmation submits one membership");

    await page.goto(base + homePath);
    await homeCode.fill(mine.code);
    await enter.click();
    await page.waitForURL(url => url.pathname === lobbyPath + "/" + mine.id);
    await page.getByRole("heading", { name: mine.name, exact: true }).waitFor();
    assert.equal(previewCodes.at(-1), mine.code, "the home form preserves leading zeroes");
    assert.deepEqual(joined, [open.id, invite.id], "members enter directly without another registration");

    await page.goto(base + homePath);
    const beforePublicLink = previewCodes.length;
    await page.locator(`main a[href="${lobbyPath}/${training.id}"]`).first().click();
    await page.getByRole("heading", { name: training.name, exact: true }).waitFor();
    assert.equal(previewCodes.length, beforePublicLink, "a public listing opens the room detail directly");
    assert.deepEqual(joined, [open.id, invite.id]);
    await button(page, "确认加入").click();
    await page.getByRole("heading", { name: /选手列表/ }).waitFor();
    assert.deepEqual(joined, [open.id, invite.id, training.id]);

    lobbyState = "rooms";
    await page.goto(base + homePath);
    await page.locator(`main a[href="${lobbyPath}#lobby-tournaments"]`).click();
    const myHeading = page.locator("#lobby-tournaments:focus");
    await myHeading.waitFor();
    assert.equal(new URL(page.url()).hash, "#lobby-tournaments");
    signedIn = false;
    await page.reload();
    await page.getByRole("link", { name: "登录并进入" }).and(page.locator('a[href*="%23lobby-tournaments"]')).click();
    await completeLogin(page);
    await myHeading.waitFor();
    assert.equal(new URL(page.url()).hash, "#lobby-tournaments");
    assert.deepEqual(errors, []);
    console.log(`PASS ${width}px ${homePath} and ${lobbyPath} room codes, login return, public links, membership, creation and paging`);
  } finally {
    await context.close();
  }
}
try {
  await run(1280, false);
  await run(390, true);
} finally {
  await browser.close();
}

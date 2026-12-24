import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { auditWidths, assertViewportBounds } from '../support/viewport-bounds.mjs';

const base = process.env.E2E_BASE_URL || "http://localhost:8001";
const browser = await chromium.launch({ headless: true, executablePath: process.env.E2E_BROWSER_PATH || undefined });
const now = "2026-11-13T12:00:00.000Z";
const roles = ["top", "jungle", "mid", "adc", "support"];
const roomName = "周五好友内战";
const nicknames = ["北辰", "阿树", "十七", "南风", "小满", "听雨", "星河", "明月", "青川", "云岫"];
const heroes = ["花木兰", "镜", "王昭君", "马可波罗", "张飞", "夏侯惇", "澜", "不知火舞", "孙尚香", "孙膑"];
const kills = [2, 3, 2, 3, 0, 3, 5, 4, 7, 1], deaths = [4, 4, 3, 5, 4, 2, 2, 2, 1, 3];
const assists = [3, 3, 5, 3, 6, 8, 7, 9, 5, 14];
const players = Array.from({ length: 10 }, (_, i) => ({
  id: i + 1, memberId: i + 1, userId: i + 1, side: i < 5 ? "red" : "blue", slot: i % 5 + 1,
  roleType: roles[i % 5], isGuest: false, isTemporary: false, isSpectator: false, tempName: null,
  gameNickname: nicknames[i], heroId: null, heroName: heroes[i], score: [7.3, 8.1, 7.6, 7.8, 6.9, 9.0, 10.8, 10.4, 12.5, 10.1][i], updatedAt: now,
  user: { id: i + 1, username: `user${i + 1}`, gameNickname: nicknames[i], gameId: `private-game-${i + 1}`, avatar: null },
  stats: { kills: kills[i], deaths: deaths[i], assists: assists[i],
    damageDealt: [44632, 68370, 76401, 72130, 18570, 65476, 83530, 81200, 98670, 26790][i],
    damageTaken: [72180, 49993, 36245, 47876, 102490, 96204, 48952, 34579, 30721, 69208][i],
    gold: [10384, 12368, 10963, 12175, 7881, 11190, 13926, 12857, 14935, 9390][i],
    participationRate: (kills[i] + assists[i]) / (i < 5 ? 10 : 20), updatedAt: now },
}));
// Blue arrives out of order. Assigned lanes can also differ from the original request.
players[6].user.avatar = "member-avatar-fixture.webp";
const split = {
  teamRed: players.slice(0, 5).map((p, i) => i === 2 ? p : { ...p, preferenceRank: i === 3 ? 2 : 1 }),
  teamBlue: players.slice(5).map((p, i) => ({
    ...p, roleType: roles[(i + 1) % roles.length], assignedRole: p.roleType, preferenceRank: i === 1 ? 2 : 1,
  })).reverse(),
  playerDetails: players.map(p => ({ userId: p.id, username: p.gameNickname })),
  strengthDiff: 100, preferenceScore: 25,
};
try {
  for (const width of auditWidths([1280, 390, 320])) {
    for (const manager of [false, true, "global"]) {
      const userId = manager ? 1 : 7, ownSide = manager ? "red" : "blue";
      let status = "DRAFT", denyDetail = false, detailRequests = 0;
      const context = await browser.newContext({ viewport: { width, height: width >= 640 ? 960 : 900 }, reducedMotion: "reduce", userAgent: width < 640 ? "Mozilla/5.0 iPhone Mobile" : "Mozilla/5.0 Windows Chrome/140", ignoreHTTPSErrors: new URL(base).hostname === "localhost" });
      await context.addCookies([{ name: "wzyt_session", value: "ui-fixture", url: base }]);
      await context.route("**/api/**", async route => {
        const url = new URL(route.request().url()), path = url.pathname;
        if (path === "/api/avatars/member-avatar-fixture.webp") return route.fulfill({ path: "public/art/arena.webp", contentType: "image/webp" });
        if (path === "/api/auth/me") return route.fulfill({ json: { user: { userId, username: nicknames[userId - 1], role: manager === "global" ? "admin" : "user" } } });
        if (path === "/api/tournaments/101") return route.fulfill({ json: { tournament: { id: 101, name: roomName, code: "628319", status: "completed", deadline: now, players, admins: [{ userId: manager === "global" ? 2 : 1, role: "owner", user: players[0].user }], applications: [], isPublic: true, splitResult: split }, splitResult: split, canViewMemberIdentity: Boolean(manager) } });
        if (path === "/api/tournaments/101/matches") return route.fulfill({ json: { matches: [{ id: 201, status, playedAt: now, ownSide, canViewArchive: Boolean(manager) || status === "SUBMITTED", winnerSide: "blue", redTotalKills: 10, blueTotalKills: 20, consistencyStatus: "PASS", _count: { screenshots: 6, players: 10, combatPosts: 0 } }] } });
        if (path === "/api/tournaments/101/matches/201") {
          detailRequests++;
          if (denyDetail) return route.fulfill({ status: 403, json: { error: "比赛结束并正式提交后，仅本队成员可查看档案" } });
          return route.fulfill({ json: { match: { id: 201, tournamentId: 101, tournamentName: roomName, status, playedAt: now, winnerSide: "blue", redTotalKills: 10, blueTotalKills: 20, consistencyStatus: "PASS", consistencyDetails: null, evidenceRevision: 1, recordRevision: 1, updatedAt: now, players: manager ? players : players.filter(p => p.side === ownSide), screenshots: [], recognition: null, disputes: [] }, access: { canManage: Boolean(manager), currentUserId: userId, isSuperAdmin: false, ownSide }, eligibleMembers: [] } });
        }
        return route.fulfill({ json: {} });
      });
      const page = await context.newPage();
      const prefix = width < 640 ? "/m" : "";
      await page.goto(`${base}${prefix}/tournaments/101`);
      const title = page.getByRole("heading", { name: roomName });
      await title.waitFor();
      assert.ok(await title.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'room title remains readable without clipping');
      assert.equal(await page.getByText(/账号：|UID：|游戏 ID：/).count(), 0, "room identity details must stay hidden, including managers");
      const own = page.getByRole("region", { name: "我的分队结果" });
      await own.waitFor();
      assert.match(await own.innerText(), new RegExp(ownSide === "blue" ? "蓝队" : "红队"));
      assert.match(await own.innerText(), ownSide === "blue" ? /我的分路：打野/ : /我的分路：对抗路/);
      const full = page.getByRole("heading", { name: "完整分队结果", exact: true });
      assert.ok((await own.boundingBox()).y < (await full.boundingBox()).y, "own team precedes full results");
      const rows = page.getByRole("table", { name: "完整分队结果" }).locator("tbody tr");
      assert.equal(await rows.count(), 5);
      for (let i = 0; i < roles.length; i++) {
        const row = rows.nth(i);
        const names = await row.locator(".room-player-name").allTextContents();
        assert.deepEqual(names, [nicknames[i], nicknames[i + 5]], "opponents share the same lane row");
        if (i === 2) assert.equal(await row.locator("td").first().locator("small").count(), 0, "older snapshots omit unknown preferences");
        assert.match(await row.locator("td").last().innerText(), i === 1 ? /第 2 志愿/ : /第 1 志愿/);
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "room fits viewport");
      await rows.nth(1).getByRole("img", { name: `${nicknames[6]}的头像` }).waitFor();
      await rows.first().getByRole("img", { name: `${nicknames[0]}的默认头像` }).waitFor();
      const fontFamilies = await page.evaluate(() => [
        getComputedStyle(document.querySelector(".room-masthead h1")).fontFamily,
        getComputedStyle(document.querySelector(".room-player-name")).fontFamily,
      ]);
      for (const family of fontFamilies) assert.match(family, /sans-serif|system-ui/i, "room headings and players use sans-serif type");
      assert.equal(await page.locator(".room-code strong").evaluate(el => getComputedStyle(el).fontVariantNumeric), "tabular-nums");
      await assertViewportBounds(page, 'room-split');
      if (process.env.E2E_SCREENSHOT_DIR) {
        await mkdir(process.env.E2E_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({ path: `${process.env.E2E_SCREENSHOT_DIR}/room-${width}-${manager}.png` });
      }
      await page.getByRole("button", { name: "比赛档案", exact: true }).click();
      await page.getByText("BETA 测试", { exact: true }).waitFor();
      if (manager) await page.getByRole("link", { name: "打开档案", exact: true }).waitFor();
      else {
        await page.getByText(/比赛结束.*正式提交.*开放/).waitFor();
        assert.equal(await page.getByRole("link", { name: "打开档案", exact: true }).count(), 0);
      }
      await page.getByRole("button", { name: "本队战术", exact: true }).click();
      const tacticLink = page.getByRole("link", { name: "进入本队战术室", exact: true });
      await tacticLink.waitFor();
      assert.match(await tacticLink.getAttribute("href"), new RegExp(`/tactics/${ownSide}$`));
      assert.equal(await page.locator(`a[href$="/tactics/${ownSide === "red" ? "blue" : "red"}"]`).count(), 0);
      status = "SUBMITTED";
      await page.getByRole("button", { name: "比赛档案", exact: true }).click();
      // Managers can already open a draft. Wait for the submitted list to
      // replace it and keep the target clear of the mobile bottom navigation.
      const archive = page.getByRole("region", { name: /永久比赛档案/ });
      await archive.getByText("已正式提交", { exact: true }).waitFor();
      const openArchive = archive.getByRole("link", { name: "打开档案", exact: true });
      const destination = prefix + "/tournaments/101/matches/201";
      assert.equal(await openArchive.getAttribute("href"), destination);
      await openArchive.evaluate(async el => {
        await document.fonts.ready;
        el.scrollIntoView({ block: "center", behavior: "instant" });
      });
      await Promise.all([page.waitForURL(url => url.pathname === destination), openArchive.click()]);
      await page.getByRole("heading", { name: "比赛档案", exact: true }).waitFor();
      await page.getByText("BETA 测试", { exact: true }).waitFor();
      if (!manager) {
        assert.equal(await page.getByText("红方阵容", { exact: true }).count(), 0, "no empty opponent team section");
        await page.getByText("蓝方阵容", { exact: true }).waitFor();
        assert.equal(await page.getByText("截图与识别", { exact: true }).count(), 0);
        await page.getByLabel("当前比分，红方 10，蓝方 20").waitFor();
      }
      assert.equal(await page.locator(`a[href$="/tactics/${ownSide === "red" ? "blue" : "red"}"]`).count(), 0, "workspace tactics only own side");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "archive fits viewport");
      await assertViewportBounds(page, 'match-archive');
      if (process.env.E2E_SCREENSHOT_DIR) {
        await page.evaluate(() => document.fonts.ready);
        const screenshot = { path: `${process.env.E2E_SCREENSHOT_DIR}/archive-${width}-${manager}.png`, style: "nextjs-portal { display:none !important; }" };
        if (width >= 1000 && manager) {
          const table = await page.locator(".match-result-table-wrap").boundingBox();
          await page.screenshot({ ...screenshot, fullPage: true, clip: { x: 0, y: 0, width, height: Math.ceil(table.y + table.height + 14) } });
        } else await page.screenshot(screenshot);
      }
      denyDetail = true;
      await page.reload();
      await page.getByRole("alert").filter({ hasText: /仅本队成员/ }).waitFor();
      const deniedRequests = detailRequests;
      await page.waitForTimeout(500);
      assert.equal(detailRequests, deniedRequests, "denied archives must not repeatedly fetch on toast rerenders");
      await context.close();
      console.log(`PASS ${width}px ${manager === "global" ? "global admin" : manager ? "manager" : "member"}: identity, own-first, archive gate, BETA, own tactics and denied state`);
    }
  }
} finally { await browser.close(); }

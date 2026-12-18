import assert from "node:assert/strict";
import { chromium } from "playwright";
import { assertViewportBounds } from "../support/viewport-bounds.mjs";

const base = process.env.E2E_BASE_URL || "http://localhost:8001";
const browser = await chromium.launch({ executablePath: process.env.E2E_BROWSER_PATH, headless: true });
const gear = {
  id: 123, itemId: 123, name: "破军", price: 2950, imageUrl: "/art/arena.webp", atk: 190,
  meta: { tier: 3, price: 2950, imageUrl: "/art/arena.webp" }, tags: ["攻击"],
  stats: [{ stat: "atk", value: 190 }], effects: [], passiveJson: [],
};
const author = { username: "星河" };
const boots = {
  ...gear, id: 124, itemId: 124, name: "神速之靴", price: 250, meta: { ...gear.meta, price: 250, tier: 1 },
  stats: [], tags: ["移动"], effects: [{ name: "神行", desc: "提高移速" }],
};
const heroes = [
  { id: 131, heroId: 131, name: "李白", title: "青莲剑仙", roleType: "jungle", heroType: 4 },
  { id: 142, heroId: 142, name: "安琪拉", title: "暗夜萝莉", roleType: "mid", heroType: 2 },
];

async function verifyHeroRoleLinks(page, prefix) {
  const catalog = base + prefix + "/heroes";
  const hero = name => page.getByRole("link", { name: `查看${name}详情` });
  await page.goto(catalog + "?role=jungle&source=home");
  await hero("李白").waitFor();
  assert.equal(await hero("安琪拉").count(), 0);
  if (prefix) await page.getByRole("button", { name: /^筛选/ }).click();
  await page.getByRole("button", { name: "中路", exact: true }).click();
  await hero("安琪拉").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("role"), "mid");
  await page.goBack();
  await hero("李白").waitFor();
  await page.goForward();
  await hero("安琪拉").waitFor();
  await page.reload();
  await hero("安琪拉").waitFor();
  assert.equal(await hero("李白").count(), 0);
  await page.getByRole("button", { name: "清除筛选" }).click();
  await hero("李白").waitFor();
  assert.equal(new URL(page.url()).search, "?source=home");
  await page.goto(catalog + "?role=unknown");
  await hero("安琪拉").waitFor();
  assert.equal(await hero("李白").count(), 1);
  await assertViewportBounds(page, "hero-catalog");
}

try {
  for (const [width, prefix] of [[1280, ""], [320, "/m"]]) {
    const context = await browser.newContext({
      viewport: { width, height: 850 }, reducedMotion: "reduce",
      ...(prefix ? { isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 iPhone Mobile" } : {}),
    });
    await context.addCookies([{ name: "wzyt_session", value: "fixture", url: base }]);
    await context.addInitScript(() => {
      if (localStorage.getItem("hero_skin_131") === null) localStorage.setItem("hero_skin_131", "2");
      window.EventSource = class { close() {} };
    });
    const page = await context.newPage();
    await context.route("**/heroes/skins/**", route => route.fulfill({ path: "public/art/arena.webp", contentType: "image/webp" }));
    const comments = [{ id: 1, authorId: 4, author, content: "河口视野开得及时。", createdAt: "2026-11-11T12:00:00Z" }];
    let liked = false;
    let heroBase = {
      hp: 3200, mp: 450, atk: 170, ap: 0, def: 90, mdef: 50, atkSpeed: 0, moveSpeed: 380,
      hpPerLv: 210, mpPerLv: 45, atkPerLv: 13, apPerLv: 0, defPerLv: 18, mdefPerLv: 8, atkSpeedPerLv: 1.5,
    };
    function post() {
      return { id: 7, title: "河道争夺战", content: "等对手交出控制后进场。", status: "published",
        createdAt: "2026-11-11T12:00:00Z", author, authorId: 4, likedByMe: liked,
        comments, videoUrl: "/sample-video", _count: { comments: comments.length, likes: Number(liked) } };
    }
    await context.route("**/api/**", async route => {
      const path = new URL(route.request().url()).pathname;
      const reply = json => route.fulfill({ json });
      if (path === "/api/auth/me") return reply({ user: { userId: 4, username: author.username, role: "user" } });
      if (path === "/api/resources/leases" && route.request().method() === "POST") {
        const { page: catalog } = route.request().postDataJSON();
        const lists = { heroes, equipment: [gear, boots] };
        assert.ok(Object.hasOwn(lists, catalog), `Unexpected resource lease for ${catalog}`);
        return reply({
          lease: { id: `public-${catalog}`, userId: null },
          immediate: { [`${catalog}.list`]: { data: lists[catalog], version: "1" } },
        });
      }
      if (path === "/api/equipment/123") return reply(gear);
      if (path === "/api/heroes/131") return reply({
        id: 131, heroId: 131, name: "李白", title: "青莲剑仙", imageUrl: "/art/arena.webp", roleType: "jungle", heroType: 4, baseJson: heroBase, meta: {}, skills: [],
        skinsJson: JSON.stringify(["初始皮肤", "已选皮肤"].map((name, i) => ({ name, index: i + 1, imageUrls: ["/art/arena.webp"] }))),
      });
      if (path === "/api/combat-posts") return reply({ posts: [post()], total: 1, totalPages: 1 });
      if (path === "/api/combat-posts/7") return reply({ post: post(), access: { canModerate: false } });
      if (path === "/api/combat-posts/7/like") liked = route.request().method() === "PUT";
      if (path === "/api/combat-posts/7/comments")
        comments.push({ ...comments[0], id: 2, content: route.request().postDataJSON().content });
      return reply({});
    });
    await verifyHeroRoleLinks(page, prefix);
    const equipmentPath = prefix + "/equipment";
    const equipmentResponse = await page.goto(base + equipmentPath);
    assert.equal(equipmentResponse?.status(), 200, `Equipment document at ${width}px: ${page.url()}`);
    assert.equal(new URL(page.url()).pathname, equipmentPath);
    const item = page.getByRole("link", { name: gear.name, exact: true });
    await item.waitFor();
    if (prefix) await page.getByRole("button", { name: /^筛选/ }).click();
    await page.getByRole("button", { name: "从低到高" }).click();
    const gearNames = page.locator(".atlas-gear-title h2");
    assert.deepEqual(await gearNames.allTextContents(), [boots.name, gear.name]);
    await page.getByRole("button", { name: "从高到低" }).click();
    assert.deepEqual(await gearNames.allTextContents(), [gear.name, boots.name]);
    // Streamed React markup can briefly contain a second, hidden form
    // outside <main>. Require a single accessible search field in the page.
    const searchGear = page.getByRole("main").getByRole("searchbox", { name: "搜索装备名称", exact: true });
    await searchGear.fill("移速");
    assert.deepEqual(await gearNames.allTextContents(), [boots.name]);
    await searchGear.fill("物理攻击");
    assert.deepEqual(await gearNames.allTextContents(), [gear.name]);
    await page.getByRole("button", { name: "清除筛选" }).click();
    if (prefix) await page.getByRole("button", { name: /^筛选/ }).click();
    await assertViewportBounds(page, "equipment-sorting-and-search");
    assert.equal(await item.getAttribute("href"), prefix + "/equipment/123");
    await item.click();
    await page.getByRole("heading", { name: "属性" }).waitFor();
    assert.equal(await page.getByRole("link", { name: /返回装备图鉴/ }).getAttribute("href"), prefix + "/equipment");
    await assertViewportBounds(page, "equipment-article");
    await page.goto(base + prefix + "/heroes/131");
    await page.locator('button[aria-label="已选皮肤"][aria-pressed="true"]').waitFor();
    const stats = page.getByRole("region", { name: "基础属性" });
    const slider = stats.getByRole("slider", { name: "预览等级" });
    const statRow = name => stats.locator(".hero-stat-row").filter({ has: page.getByText(name, { exact: true }) });
    assert.equal(await statRow("最大生命").locator("strong").innerText(), "6140");
    await slider.press("Home");
    assert.equal(await statRow("最大生命").locator("strong").innerText(), "3200");
    await slider.press("ArrowRight");
    assert.equal(await slider.getAttribute("aria-valuetext"), "2 级");
    assert.equal(await statRow("最大生命").locator("strong").innerText(), "3410");
    assert.equal(await statRow("攻击速度").locator("strong").innerText(), "1.5%");
    if (prefix) {
      await slider.tap();
      const middle = Number(await slider.inputValue());
      assert.ok(middle > 2 && middle < 15);
      assert.equal(await statRow("最大生命").locator("strong").innerText(), String(3200 + 210 * (middle - 1)));
    }
    await slider.press("End");
    assert.equal(await statRow("最大生命").locator("small").innerText(), "1 级 3200 · 每级 +210");
    assert.equal(await statRow("移动速度").locator("strong").innerText(), "380");
    await assertViewportBounds(page, "hero-level-preview");
    assert.equal(await page.evaluate(() => localStorage.getItem("hero_skin_131")), "2");
    await page.getByRole("button", { name: "初始皮肤", exact: true }).click();
    heroBase = null;
    await page.reload();
    await page.locator('button[aria-label="初始皮肤"][aria-pressed="true"]').waitFor();
    await stats.getByText(/使用刺客职业参考值/).waitFor();
    assert.equal(await statRow("最大生命").locator("strong").innerText(), "6460");
    await page.goto(base + prefix + "/combat");
    await page.getByRole("link", { name: post().title, exact: true }).click();
    await page.getByRole("heading", { name: post().title, exact: true }).waitFor();
    const commentText = page.getByText(comments[0].content, { exact: true });
    const fonts = await commentText.evaluate(node => {
      const signature = role => getComputedStyle(document.documentElement).getPropertyValue(role).trim().split(",")[0];
      return {
        comment: getComputedStyle(node).fontFamily.includes(signature("--font-player")),
        title: getComputedStyle(document.querySelector("h1")).fontFamily.includes(signature("--font-report")),
      };
    });
    assert.deepEqual(fonts, { comment: true, title: true });
    await page.getByRole("button", { name: /点赞/ }).click();
    await page.getByRole("button", { name: /已赞/ }).waitFor();
    await page.getByLabel("复盘意见").fill("最后一波有兵线再上高地。");
    await page.getByRole("button", { name: "发表评论" }).click();
    await page.getByText("最后一波有兵线再上高地。", { exact: true }).waitFor();
    await assertViewportBounds(page, "combat-article");
    console.log("PASS", width, "hero role links and history, equipment links, saved hero skins, post reading, typography, likes and comments");
    await context.close();
  }
} finally {
  await browser.close();
}

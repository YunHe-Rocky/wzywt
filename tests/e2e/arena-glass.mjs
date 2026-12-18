import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.E2E_BASE_URL || "http://localhost:8001";
const browser = await chromium.launch({ headless: true, executablePath: process.env.E2E_BROWSER_PATH || undefined });
try {
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "no-preference" });
  const page = await desktop.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(base);
  const masthead = page.getByRole("link", { name: "王者演武堂首页" });
  await masthead.waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator("html").evaluate(el => getComputedStyle(el).colorScheme), "light");
  const homeBrand = await masthead.locator("span").last().evaluate(el => ({
    inSquadSurface: Boolean(el.closest(".squad-surface")),
    font: getComputedStyle(el).fontFamily,
    accent: getComputedStyle(document.body).getPropertyValue("--squad-accent").trim(),
  }));
  assert.ok(homeBrand.inSquadSurface && homeBrand.font.includes("Yanwu Masthead"));
  assert.equal(homeBrand.accent, "#087768");
  const codeInput = page.getByRole("textbox", { name: "房间号", exact: true });
  await codeInput.focus();
  await page.keyboard.press("Control+k");
  assert.equal(await page.getByRole("dialog", { name: "快速导航" }).isVisible(), false);
  assert.ok(await codeInput.evaluate(node => document.activeElement === node), "A shortcut never interrupts room-code editing");
  const nav = page.getByRole("navigation", { name: "主导航" });
  const lobby = nav.getByRole("link", { name: "赛事大厅" });
  await lobby.focus();
  await page.keyboard.press("Enter");
  await page.waitForURL(url => url.pathname === "/tournaments");
  assert.equal(await lobby.getAttribute("aria-current"), "page");
  await page.goto(base + "/tournaments?source=nav#create-room");
  await page.getByRole("link", { name: "登录", exact: true }).click();
  await page.waitForURL(url => url.pathname === "/login");
  assert.equal(new URL(page.url()).searchParams.get("redirect"), "/tournaments?source=nav#create-room");
  await page.goBack();
  await masthead.waitFor();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await masthead.click();
  await page.waitForURL(url => url.pathname === "/");
  assert.equal(await page.locator("dialog:modal").count(), 0);
  assert.equal((await page.goto(base + "/heroes"))?.status(), 200, "Hero catalog must load after fast navigation");
  await masthead.waitFor();
  assert.equal(await page.locator(".squad-surface").count(), 0);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--squad-accent").trim()), "");
  assert.ok(await masthead.locator("span").last().evaluate(el => getComputedStyle(el).fontFamily.includes("Yanwu Masthead")));

  const quick = page.getByRole("button", { name: "快速导航" });
  const palette = page.getByRole("dialog", { name: "快速导航" });
  const search = palette.getByRole("combobox", { name: "搜索页面或房间操作" });
  await quick.click();
  await search.fill("没有这个页面");
  await palette.getByRole("status").filter({ hasText: "没有匹配" }).waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await quick.evaluate(node => node === document.activeElement), "Dismissal returns focus to the trigger");
  await page.keyboard.press("Control+k");
  await search.waitFor();
  assert.ok(await search.evaluate(node => node === document.activeElement && node.value === ""));
  await search.fill("图鉴");
  assert.equal(await palette.getByRole("option").count(), 2);
  await page.keyboard.press("ArrowDown");
  const selected = palette.getByRole("option", { name: "装备图鉴", selected: true });
  assert.equal(await search.getAttribute("aria-activedescendant"), await selected.getAttribute("id"));
  await page.keyboard.press("ArrowUp");
  await palette.getByRole("option", { name: "英雄图鉴", selected: true }).waitFor();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForURL(url => url.pathname === "/equipment");
  await palette.waitFor({ state: "hidden" });
  await desktop.close();

  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    reducedMotion: "reduce", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1",
  });
  const phone = await mobile.newPage();
  phone.on("pageerror", e => errors.push(e.message));
  const landing = await phone.goto(base);
  assert.equal(landing?.status(), 200, `Mobile landing at ${phone.url()} must load before probing navigation`);
  assert.equal(phone.url(), new URL("/m", base).href, "Mobile home must stay on the configured origin");
  const dock = phone.getByRole("navigation", { name: "底部导航" });
  const catalog = dock.getByRole("button", { name: "打开图鉴菜单" });
  await catalog.tap();
  await dock.getByRole("link", { name: "装备", exact: true }).waitFor();
  await phone.keyboard.press("Escape");
  assert.ok(await catalog.evaluate(el => el === document.activeElement));
  await catalog.tap();
  await dock.getByRole("link", { name: "装备", exact: true }).tap();
  await phone.waitForURL(url => url.pathname === "/m/equipment");
  assert.equal(await catalog.getAttribute("data-current"), "true");
  await dock.getByRole("link", { name: "赛事", exact: true }).tap();
  await phone.waitForURL(url => url.pathname === "/m/tournaments");
  assert.equal(await dock.getByRole("link", { name: "赛事", exact: true }).getAttribute("aria-current"), "page");
  await phone.setViewportSize({ width: 320, height: 720 });
  await phone.getByRole("button", { name: "快速导航" }).tap();
  const sheet = phone.getByRole("dialog", { name: "快速导航" });
  const bounds = await sheet.boundingBox();
  assert.ok(bounds && Math.abs(bounds.y + bounds.height - 720) <= 1 && bounds.width <= 320,
    "The quick navigation sheet fits the narrow viewport and meets its bottom edge");
  assert.equal(await sheet.evaluate(node => getComputedStyle(node).animationName), "none");
  await sheet.getByRole("combobox").fill("开房");
  await sheet.getByRole("option", { name: "创建房间" }).tap();
  await phone.waitForURL(url => url.pathname === "/m/tournaments" && url.hash === "#create-room");
  const login = phone.getByRole("link", { name: "登录并进入" });
  await login.click();
  await phone.waitForURL(url => url.pathname === "/m/login");
  assert.equal(new URL(phone.url()).searchParams.get("redirect"), "/m/tournaments#create-room");
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  console.log("Desktop and mobile shell passed: route-scoped typography and colors, keyboard, catalog menu, focus, reduced motion and navigation.");
} finally { await browser.close(); }

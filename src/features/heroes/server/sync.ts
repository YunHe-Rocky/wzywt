import { prisma } from "@/lib/db";
import { resourceCheckpoint, resourceGovernor } from "@/lib/resource-governor";
import { parse, serialize, type DefaultTreeAdapterTypes as Html } from "parse5";
import * as iconv from "iconv-lite";
import { createHash } from "crypto";
import { getHeaders, validateCrawlUrl } from "@/lib/anti-bot";
import { readResponseBytes } from "@/lib/http-response";
import { cacheDel, cacheDelPattern } from "@/lib/redis";
import {
  createHeroSkins,
  KNOWN_MINGGE_PAIRS,
  mergeHeroCatalog,
  type HeroCatalogRecord,
} from "@/features/heroes/model";

const DEFAULTS = {
  hero_list_page: "https://pvp.qq.com/web201605/herolist.shtml",
  hero_list_json: "https://pvp.qq.com/web201605/js/herolist.json",
  hero_detail_base: "https://pvp.qq.com/web201605/herodetail",
  hero_img_base: "https://game.gtimg.cn/images/yxzj/img201606/heroimg/{id}/{id}.jpg",
  skin_img_base: "https://game.gtimg.cn/images/yxzj/img201606/skin/hero-info/{id}/{id}-bigskin-{idx}.jpg",
};

type CrawlConfig = typeof DEFAULTS;

export async function getCrawlConfig(): Promise<CrawlConfig> {
  const row = await prisma.kvCache.findUnique({ where: { key: "config:crawl_urls" } });
  if (!row) return { ...DEFAULTS };
  try {
    const saved = JSON.parse(row.value) as Partial<CrawlConfig>;
    const config = { ...DEFAULTS, ...saved };
    for (const key of Object.keys(DEFAULTS) as Array<keyof CrawlConfig>) {
      config[key] = validateCrawlUrl(config[key]);
    }
    return config;
  } catch (error) {
    console.warn("[sync] invalid crawl configuration; using trusted defaults", error instanceof Error ? error.message : error);
    return { ...DEFAULTS };
  }
}

interface RawHero {
  ename: number;
  cname: string;
  title: string;
  hero_type: number;
  hero_type2?: number;
  id_name?: string;
  skin_name?: string;
}

// Official type: 1=战士 2=法师 3=坦克 4=刺客 5=射手 6=辅助
// Map to lane: use hero_type2 as fallback for ambiguous heroes
const CLASS_TO_LANE: Record<number, string> = {
  1: "top",      // 战士 → 上路
  2: "mid",      // 法师 → 中路
  3: "top",      // 坦克 → 上路
  4: "jungle",   // 刺客 → 打野
  5: "adc",      // 射手 → 发育路
  6: "support",  // 辅助 → 游走
};

// Heroes where class→lane mapping needs manual correction
// Format: heroId → correct lane
// Fill in based on confirmed in-game lane data
const LANE_OVERRIDES: Record<number, string> = {
  // Add confirmed overrides here
};

function resolveRoleType(h: RawHero): string {
  if (LANE_OVERRIDES[h.ename]) return LANE_OVERRIDES[h.ename];
  return CLASS_TO_LANE[h.hero_type] || "top";
}

function sanitize(s: string): string {
  return s.replace(/\0/g, "").replace(/�/g, "").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").trim();
}

// ── Fetch hero detail page ──────────────────────────────────────────
export async function fetchDetail(cfg: CrawlConfig, heroId: number, idName?: string): Promise<string> {
  // 数字页优先（数据最新），拼音页兜底（部分重做英雄专属页可能有额外信息）
  // Keep known fallback names here so sync and monitoring use the same source.
  if (heroId === 119) idName = "bianque";
  const base = cfg.hero_detail_base.replace(/\/$/, "");
  const urls: string[] = [`${base}/${heroId}.shtml`];
  if (idName) urls.push(`${base}/${idName}.shtml`);

  for (const url of urls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(validateCrawlUrl(url), {
          headers: getHeaders(),
          signal: AbortSignal.timeout(10000),
          redirect: "error",
        });
        if (!res.ok) {
          await res.body?.cancel();
          break;
        }
        const buf = Buffer.from(await readResponseBytes(res, 4 * 1024 * 1024));
        // Try multiple encodings
        for (const enc of ["gbk", "utf-8", "gb2312"]) {
          const html = iconv.decode(buf, enc);
          // Check if decoding worked (should contain Chinese characters)
          if (html.includes("英雄") || html.includes("技能") || html.includes("玩法")) {
            return html.replace(/\0/g, "").replace(/�/g, "?");
          }
        }
        break; // Page loaded but encoding detection failed - use GBK
      } catch {
        if (attempt === 0) await new Promise((r) => setTimeout(r, 500));
      }
    }
  }
  return "";
}

// ── Check if image URL exists ───────────────────────────────────────
async function imgExists(url: string): Promise<boolean> {
  try {
    const res = await fetch(validateCrawlUrl(url), {
      method: "HEAD",
      headers: getHeaders(),
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
    const ok = res.ok;
    await res.body?.cancel();
    return ok;
  } catch {
    return false;
  }
}

// ── Parse skins ─────────────────────────────────────────────────────
function parseDetailSkinNames(html: string): string | undefined {
  const match = html.match(/data-imgname="([^"]*)"/);
  return match?.[1];
}

// ── Parse 命格 ─────────────────────────────────────────────────────
function parseMingGe(html: string): { hasMingGe: boolean; mingGeName: string | null } {
  // 查找详情页中是否有"命格"相关 tab/section
  // 常见模式：
  // 1. 导航 tab 中包含"命格"文字
  // 2. 页面中有 mingge/fate 相关的 class 或 id
  // 3. data 属性中包含命格信息

  if (html.includes("命格")) {
    // 尝试提取命格形态名称
    // 匹配模式如: "命格：心魔六耳" 或 "命格形态：心魔六耳" 或 data-name="心魔六耳"
    const nameMatch = html.match(/命格[：:]\s*([^<\s]+)/) ||
      html.match(/命格形态[：:]\s*([^<\s]+)/) ||
      html.match(/data-mingge-name="([^"]+)"/) ||
      html.match(/命格名称[：:]\s*([^<\s]+)/);
    return { hasMingGe: true, mingGeName: nameMatch ? sanitize(nameMatch[1]) : null };
  }

  return { hasMingGe: false, mingGeName: null };
}

// The two catalog pages use fixed tags and class names. Walk the same
// HTML5 tree directly, in document order, without a selector engine.
function* descendants(root?: Html.ParentNode): Generator<Html.ChildNode> {
  if (!root) return;
  const stack = root.childNodes.slice().reverse();
  while (stack.length) {
    const node = stack.pop()!;
    yield node;
    if ("childNodes" in node) {
      for (let i = node.childNodes.length - 1; i >= 0; --i) stack.push(node.childNodes[i]);
    }
  }
}

function attr(node: Html.Element | undefined, key: string): string {
  return node?.attrs.find(item => item.name === key)?.value ?? "";
}

function elements(root: Html.ParentNode | undefined, tag: string | null, className?: string): Html.Element[] {
  const items: Html.Element[] = [];
  for (const node of descendants(root)) {
    if (!("tagName" in node) || (tag && node.tagName !== tag)) continue;
    if (!className || attr(node, "class").split(/\s+/).includes(className)) items.push(node);
  }
  return items;
}

function textOf(root?: Html.ParentNode): string {
  let result = "";
  for (const node of descendants(root)) if ("value" in node) result += node.value;
  return result;
}

// ── Parse skills ────────────────────────────────────────────────────
export function parseSkills(html: string): { name: string; cd: string; cost: string; desc: string }[] {
  const page = parse(html);

  // 1. Standard page: .skill-show .show-list
  const skills: { name: string; cd: string; cost: string; desc: string }[] = [];
  const entries = elements(page, null, "skill-show").flatMap(group => elements(group, null, "show-list"));
  for (const item of entries) {
    const title = elements(item, null, "skill-name")[0];
    const name = sanitize(textOf(elements(title, "b")[0]));
    if (!name) continue;
    const spans = elements(title, "span");
    skills.push({
      name,
      cd: sanitize(textOf(spans[0]).replace(/冷却值[：:]\s*/, "")),
      cost: sanitize(textOf(spans[1]).replace(/消耗[：:]\s*/, "")),
      desc: sanitize(textOf(elements(item, null, "skill-desc")[0])),
    });
  }
  if (skills.length >= 3) return skills;

  // 2. Preview page: .detail-js with <b> skill titles
  const detail = elements(page, null, "detail-js")[0];
  if (detail) {
    const previewSkills: { name: string; cd: string; cost: string; desc: string }[] = [];
    const html = serialize(detail);

    // Split by <b>...</b> blocks to extract title + description pairs
    const bRegex = /<b[^>]*>(?:<font[^>]*>)?([^<]+)(?:<\/font>)?<\/b>\s*(?:<br\s*\/?>\s*)?([^<]*)/gi;
    let match: RegExpExecArray | null;
    while ((match = bRegex.exec(html)) !== null) {
      const title = sanitize(match[1]);
      const desc = sanitize(match[2] || "");
      if (!title || !desc) continue;
      if (title === "连招" || title.includes("连招") || title.includes("升级推荐")) continue;
      if (title.length > 20) continue;
      previewSkills.push({ name: title, cd: "", cost: "", desc });
    }

    // If regex found nothing, try text-based extraction
    if (previewSkills.length === 0) {
      const text = sanitize(textOf(detail));
      const lines = text.split(/[。！？\n]/).filter((l) => l.length > 10);
      if (lines.length >= 2) {
        previewSkills.push({ name: "技能详情", cd: "", cost: "", desc: lines.slice(0, 3).join("。") });
      }
    }

    if (previewSkills.length >= 2) return previewSkills;
  }

  // 3. 新版HTML（如bianque.shtml）：<b class="skill-name"><b>名</b></b> + <p class="skill-desc">
  const newSkills: { name: string; cd: string; cost: string; desc: string }[] = [];
  const nameRe = /skill-name"[^>]*>\s*<b>([^<]+)<\/b>/g;
  const descRe = /skill-desc"[^>]*>([^<]+)/g;
  const names: string[] = []; const descs: string[] = [];
  let nm: RegExpExecArray | null;
  while ((nm = nameRe.exec(html)) !== null) names.push(sanitize(nm[1]));
  while ((nm = descRe.exec(html)) !== null) descs.push(sanitize(nm[1]));
  for (let i = 0; i < Math.min(names.length, descs.length); i++) {
    if (names[i].length > 20) continue;
    newSkills.push({ name: names[i], cd: "", cost: "", desc: descs[i] });
  }
  if (newSkills.length >= 2) return newSkills;

  return [{ name: "数据暂缺", cd: "", cost: "", desc: "" }];
}

// ── Parse hero list from herolist.shtml ─────────────────────────────
export async function fetchHeroList(
  cfg: CrawlConfig,
  options: { requireComplete?: boolean } = {},
): Promise<HeroCatalogRecord[]> {
  const { fetchWithRetry } = await import("@/lib/anti-bot");
  // 1. Scrape herolist.shtml for correct hero IDs + names
  const htmlRes = await fetchWithRetry(cfg.hero_list_page, {
    timeout: 15000,
    referer: "https://pvp.qq.com/",
    isJson: false,
  });
  const idMap = new Map<number, string>(); // ename → cname from HTML
  if (htmlRes.ok && htmlRes.text) {
    const page = parse(htmlRes.text as string);
    for (const link of elements(page, "a")) {
      const href = attr(link, "href");
      const m = href.match(/herodetail\/(\d+)\.shtml/);
      if (m) {
        const ename = parseInt(m[1]);
        const cname = attr(elements(link, "img")[0], "alt") || textOf(link).trim();
        if (ename && cname && !idMap.has(ename)) idMap.set(ename, cname);
      }
    }
  }
  console.log(`[sync] ${idMap.size} heroes from herolist.shtml`);

  // 2. Get supplementary data (title, hero_type) from herolist.json
  const jsonRes = await fetchWithRetry(cfg.hero_list_json, {
    timeout: 15000, referer: "https://pvp.qq.com/", isJson: true,
  });
  const jsonHeroes = (jsonRes.ok && Array.isArray(jsonRes.json) ? jsonRes.json as RawHero[] : []);
  // A partial catalog is useful for explicit sync's existing fallback, but its
  // default metadata must never be treated as a detected upstream change.
  if (options.requireComplete && (!htmlRes.ok || idMap.size === 0 || !jsonRes.ok || jsonHeroes.length === 0)) {
    throw new Error("Hero catalog sources unavailable or empty");
  }
  // 3. 使用 HTML + JSON 并集。命格/新英雄可能只出现在 JSON，不能被 HTML 主列表丢弃。
  const heroes = mergeHeroCatalog(idMap, jsonHeroes);
  if (heroes.length < 50) throw new Error(`Only ${heroes.length} heroes found`);
  return heroes;
}

export type SyncProgress = { phase: string; current: number; total: number; message: string };

// ── Main sync ───────────────────────────────────────────────────────
export async function syncHeroes(onProgress?: (p: SyncProgress) => void): Promise<{ inserted: number; updated: number }> {
  const cfg = await getCrawlConfig();
  const progress = (phase: string, current: number, total: number, message: string) => {
    onProgress?.({ phase, current, total, message });
  };

  console.log("[sync] Fetching hero list...");
  progress("list", 0, 1, "正在获取英雄列表...");
  const heroes = await fetchHeroList(cfg);
  console.log(`[sync] ${heroes.length} heroes in list`);
  progress("list", 1, 1, `获取到 ${heroes.length} 个英雄`);

  let inserted = 0;
  let updated = 0;
  let imageFallbacks = 0;
  let detail404s = 0;

  // Adapt each batch to current pressure; an internal job can take longer
  // instead of keeping the process at its peak concurrency throughout.
  for (let b = 0; b < heroes.length;) {
    await resourceCheckpoint("hero-details");
    const batchSize = resourceGovernor.concurrency();
    const batch = heroes.slice(b, b + batchSize);
    progress("sync", b, heroes.length, `同步英雄数据 ${b + 1}/${heroes.length}...`);
    const results = await Promise.all(
      batch.map(async (h) => {
        const roleType = resolveRoleType(h);
        const html = await fetchDetail(cfg, h.ename, (h as any).id_name);

        // Skills
        const skills = html ? parseSkills(html) : [{ name: "数据暂缺", cd: "", cost: "", desc: "" }];
        const skillsJson = JSON.stringify(skills);

        // Skins
        const skins = createHeroSkins({
          heroId: h.ename,
          officialSkinNames: h.skin_name,
          detailSkinNames: html ? parseDetailSkinNames(html) : undefined,
          fallbackName: h.title || h.cname,
          skinImageTemplate: cfg.skin_img_base,
          heroImageTemplate: cfg.hero_img_base,
        });
        const skinsJson = JSON.stringify(skins);

        // 命格
        const mingGe = html ? parseMingGe(html) : { hasMingGe: false, mingGeName: null };

        // Image: prefer bigskin-1, fallback to heroimg
        const bigskin = cfg.skin_img_base.replace(/{id}/g, String(h.ename)).replace("{idx}", "1");
        const heroimg = cfg.hero_img_base.replace(/{id}/g, String(h.ename));
        let imageUrl: string;
        if (await imgExists(bigskin)) {
          imageUrl = bigskin;
        } else {
          imageUrl = heroimg;
          imageFallbacks++;
        }

        if (!html) detail404s++;

        // Compute data hash for change detection
        const dataHash = createHash("md5").update(skillsJson).update(skinsJson).digest("hex");

        return { h, roleType, skills, skillsJson, skinsJson, imageUrl, dataHash, hasDetail: !!html, mingGe };
      })
    );

    for (const { h, roleType, skills, skillsJson, skinsJson, imageUrl, dataHash, mingGe } of results) {
      const changed = false;
      const existing = await prisma.hero.findUnique({ where: { heroId: h.ename } });
      if (!existing) {
        await prisma.hero.create({
          data: { heroId: h.ename, name: h.cname, title: h.title, roleType, heroType: h.hero_type, heroType2: h.hero_type2 ?? 0, imageUrl, skinsJson, skillsJson, dataHash, mingge: mingGe.hasMingGe, minggeName: mingGe.mingGeName },
        });
        console.log(`[sync] NEW #${h.ename} ${h.cname}${mingGe.hasMingGe ? ` 命格:${mingGe.mingGeName || '?'}` : ""}`);
        inserted++;
      } else {
        // Compare for changes
        const changes: string[] = [];
        if (existing.name !== h.cname) changes.push(`name:${existing.name}→${h.cname}`);
        if (existing.title !== h.title) changes.push(`title:${existing.title}→${h.title}`);
        if (existing.heroType !== h.hero_type) changes.push(`heroType:${existing.heroType}→${h.hero_type}`);
        if (existing.heroType2 !== (h.hero_type2 ?? 0)) changes.push(`heroType2:${existing.heroType2}→${h.hero_type2 ?? 0}`);
        if (existing.imageUrl !== imageUrl) changes.push(`imageUrl changed`);
        if (existing.dataHash !== dataHash) changes.push(`data changed`);
        if (mingGe.hasMingGe && existing.mingge !== mingGe.hasMingGe) changes.push(`mingge:${existing.mingge}→${mingGe.hasMingGe}`);
        if (mingGe.hasMingGe && (existing.minggeName || null) !== mingGe.mingGeName) changes.push(`minggeName:${existing.minggeName}→${mingGe.mingGeName}`);

        if (changes.length > 0) {
          console.log(`[sync] #${h.ename} ${h.cname}: ${changes.join(" | ")}`);
        }

        // Update official data fields, preserve roleType & mingge (manually maintained)
        const updateData: Record<string, unknown> = {
          name: h.cname, title: h.title, heroType: h.hero_type, heroType2: h.hero_type2 ?? 0, imageUrl, skinsJson, skillsJson, dataHash,
        };
        // Never clear existing mingge — only update if crawler positively detected it
        if (mingGe.hasMingGe) {
          updateData.mingge = true;
          updateData.minggeName = mingGe.mingGeName;
        }
        await prisma.hero.update({ where: { heroId: h.ename }, data: updateData });
        updated++;
      }

      // Upsert hero_skills rows — enrich via plugin pipeline
      const { processSkill } = await import("@/core/game");
      const skillRows = skills.map((s, i) => {
        const enriched = processSkill({
          heroId: h.ename, heroName: h.cname,
          skillIndex: i, name: s.name, cd: s.cd, cost: s.cost, desc: s.desc,
        });
        return {
          heroId: h.ename,
          skillIndex: i,
          name: s.name,
          cd: s.cd,
          cost: s.cost,
          desc: s.desc,
          dataHash: createHash("md5").update(JSON.stringify(s)).digest("hex"),
          extraJson: enriched.extraJson as any,
        };
      });
      // Delete old skills then create new
      await prisma.heroSkill.deleteMany({ where: { heroId: h.ename } });
      await prisma.heroSkill.createMany({ data: skillRows });

    }

    console.log(`[sync] ${Math.min(b + batchSize, heroes.length)}/${heroes.length} done`);
    b += batchSize;
  }

  // 命格关系由确定 heroId 绑定；同步后自动恢复，避免依赖一次性迁移脚本。
  for (const pair of KNOWN_MINGGE_PAIRS) {
    const count = await prisma.hero.count({
      where: { heroId: { in: [pair.baseId, pair.formId] } },
    });
    if (count !== 2) continue;
    await prisma.$transaction([
      prisma.hero.update({
        where: { heroId: pair.baseId },
        data: {
          mingge: true,
          minggeName: pair.formName,
          minggeRelatedId: pair.formId,
        },
      }),
      prisma.hero.update({
        where: { heroId: pair.formId },
        data: {
          mingge: true,
          minggeName: null,
          minggeRelatedId: pair.baseId,
        },
      }),
    ]);
  }

  // Invalidate once after all database writes so readers cannot retain a partially refreshed catalog.
  await Promise.all([
    cacheDelPattern("hero:v2:*"),
    cacheDel("heroes", "list:v2"),
  ]);

  console.log(`[sync] Complete: ${inserted} new, ${updated} updated, ${imageFallbacks} img fallback, ${detail404s} no detail page`);
  progress("done", 1, 1, `同步完成: ${inserted} 新增, ${updated} 更新`);
  return { inserted, updated };
}

// Self-execute only when run directly via the package sync-heroes script.
// (removed from auto-execution to prevent accidental triggers)

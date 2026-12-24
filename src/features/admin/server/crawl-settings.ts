import { validateCrawlUrl } from "@/lib/anti-bot";
import { prisma } from "@/lib/db";
import { ServiceError } from "@/lib/service-error";

const DEFAULTS: Record<string, string> = {
  hero_list_page: "https://pvp.qq.com/web201605/herolist.shtml",
  hero_list_json: "https://pvp.qq.com/web201605/js/herolist.json",
  hero_detail_base: "https://pvp.qq.com/web201605/herodetail",
  hero_img_base: "https://game.gtimg.cn/images/yxzj/img201606/heroimg/{id}/{id}.jpg",
  skin_img_base: "https://game.gtimg.cn/images/yxzj/img201606/skin/hero-info/{id}/{id}-bigskin-{idx}.jpg",
};

const KEY = "config:crawl_urls";

export const crawlSettingNames = Object.keys(DEFAULTS);

function parseSettings(input: Record<string, unknown>) {
  const settings: Record<string, string> = {};
  for (const key of crawlSettingNames) {
    const url = input[key];
    if (url === undefined) continue;
    if (typeof url !== "string" || !url || url.length > 2048) throw new ServiceError("VALIDATION_ERROR", "爬取地址无效");
    try { settings[key] = validateCrawlUrl(url); }
    catch { throw new ServiceError("VALIDATION_ERROR", "爬取地址仅允许受信任的 HTTPS 官方域名"); }
  }
  return settings;
}

export async function crawlSettings() {
  const row = await prisma.kvCache.findUnique({ where: { key: KEY }, select: { value: true } });
  return { settings: { ...DEFAULTS, ...row && parseSettings(JSON.parse(row.value)) } };
}

export async function saveCrawlSettings(input: Record<string, unknown>) {
  const updates = parseSettings(input);
  if (!Object.keys(updates).length) throw new ServiceError("VALIDATION_ERROR", "没有可更新的地址");
  const value = JSON.stringify(updates);
  await prisma.kvCache.upsert({ where: { key: KEY }, update: { value }, create: { key: KEY, value } });
  return { ok: true, settings: { ...DEFAULTS, ...updates } };
}

import { prisma } from "@/lib/db";
import { ServiceError } from "@/lib/service-error";
import { resourceScheduler } from "@/features/resource-scheduler/server/registry";
import { broadcastHeroUpdate } from "./events";
import { cacheDel, cacheGet, cacheSet } from "@/lib/redis";
import { ROLE_LABELS, CLASS_LABELS, ROLES } from "@/core/game";

export async function heroDetail(heroId: number) {
  // Try Redis cache
  const cached = await cacheGet("hero:v2", heroId);
  if (cached) return cached;

  const hero = await prisma.hero.findUnique({ where: { heroId } });
  if (!hero) throw new ServiceError("NOT_FOUND", "英雄不存在");

  // Fetch skills from hero_skills table (fallback to JSON for migration period)
  let skills = await prisma.heroSkill.findMany({
    where: { heroId },
    orderBy: { skillIndex: "asc" },
    select: { name: true, cd: true, cost: true, desc: true, damageType: true, skillIndex: true, extraJson: true },
  });

  // Fallback: use old skillsJson if hero_skills is empty (migration not yet run)
  if (skills.length === 0 && hero.skillsJson) {
    try {
      const legacy = JSON.parse(hero.skillsJson);
      skills = (Array.isArray(legacy) ? legacy : []).map((s: Record<string, unknown>, i: number) => ({
        name: String(s.name || ""),
        cd: String(s.cd || ""),
        cost: String(s.cost || ""),
        desc: String(s.desc || ""),
        damageType: null,
        skillIndex: i,
        extraJson: null,
      }));
    } catch { /* ignore */ }
  }

  const [override, secondaryLanes] = await Promise.all([
    prisma.heroLaneOverride.findUnique({ where: { heroId } }),
    prisma.heroSecondaryLane.findMany({ where: { heroId }, orderBy: { id: "asc" } }),
  ]);

  const roleType = override?.roleType || hero.roleType;
  const secondaryRoleTypes = secondaryLanes
    .map((lane) => lane.roleType)
    .filter((lane) => lane !== roleType);

  // 统一 extraJson（与装备 API 对齐）
  const tags: string[] = [];
  if (ROLE_LABELS[roleType]) tags.push(ROLE_LABELS[roleType]);
  for (const lane of secondaryRoleTypes) {
    if (ROLE_LABELS[lane]) tags.push(`兼${ROLE_LABELS[lane]}`);
  }
  if (CLASS_LABELS[hero.heroType]) tags.push(CLASS_LABELS[hero.heroType]);
  if (hero.mingge) tags.push("命格");

  const result = {
    id: hero.heroId,
    name: hero.name,
    meta: {
      title: hero.title,
      roleType,
      secondaryRoleTypes,
      heroType: hero.heroType,
      heroType2: hero.heroType2,
      imageUrl: hero.imageUrl,
      skinsJson: hero.skinsJson,
      mingge: hero.mingge ? { name: hero.minggeName, relatedId: hero.minggeRelatedId } : null,
    },
    tags,
    baseJson: hero.baseJson,
    stats: [] as { stat: string; value: number }[],
    effects: skills.flatMap(skill => {
      const extra = skill.extraJson;
      if (!extra || typeof extra !== "object" || Array.isArray(extra) || !Array.isArray(extra.damage)) return [];
      return extra.damage.flatMap(effect => effect && typeof effect === "object" && !Array.isArray(effect)
        ? [{ ...effect, skillIndex: skill.skillIndex, skillName: skill.name }] : []);
    }),
    skills,
    // backwards compat
    heroId: hero.heroId,
    id_db: hero.id,
    title: hero.title,
    roleType,
    secondaryRoleTypes,
    heroType: hero.heroType,
    heroType2: hero.heroType2,
    imageUrl: hero.imageUrl,
    skinsJson: hero.skinsJson,
    mingge: hero.mingge,
    minggeName: hero.minggeName,
    minggeRelatedId: hero.minggeRelatedId,
  };

  await cacheSet("hero:v2", heroId, result, 3600);

  return result;
}

export async function updateHeroLanes(heroId: number, input: Record<string, unknown>) {
  const { roleType, secondaryRoleTypes } = input;
  if (typeof roleType !== "string" || !ROLES.includes(roleType as (typeof ROLES)[number])) {
    throw new ServiceError("VALIDATION_ERROR", "无效分路");
  }
  if (
    !Array.isArray(secondaryRoleTypes) || secondaryRoleTypes.length > ROLES.length
    || secondaryRoleTypes.some((lane) => typeof lane !== "string" || !ROLES.includes(lane as (typeof ROLES)[number]))
  ) {
    throw new ServiceError("VALIDATION_ERROR", "无效附属分路");
  }
  const normalizedSecondary = Array.from(new Set(secondaryRoleTypes as string[]))
    .filter((lane) => lane !== roleType);

  const hero = await prisma.hero.findUnique({ where: { heroId }, select: { heroId: true, name: true, heroType: true, heroType2: true } });
  if (!hero) throw new ServiceError("NOT_FOUND", "英雄不存在");

  // 主/附属分路同事务写入，避免并发读取到冲突状态。
  await prisma.$transaction(async (tx) => {
    await tx.heroLaneOverride.upsert({
      where: { heroId },
      create: { heroId, roleType },
      update: { roleType },
    });
    await tx.heroSecondaryLane.deleteMany({ where: { heroId } });
    if (normalizedSecondary.length > 0) {
      await tx.heroSecondaryLane.createMany({
        data: normalizedSecondary.map((lane) => ({ heroId, roleType: lane })),
      });
    }
  });

  await Promise.all([
    cacheDel("heroes", "list:v2"),
    cacheDel("hero:v2", heroId),
    resourceScheduler.invalidate("heroes.list"),
  ]);

  broadcastHeroUpdate([{ heroId, name: hero.name }]);
  return { ...hero, roleType, secondaryRoleTypes: normalizedSecondary };
}

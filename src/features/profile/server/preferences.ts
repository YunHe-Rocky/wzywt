import { Prisma } from "@prisma/client";
import { normalizeHeroPowerScore, ROLES } from "@/core/game";
import { prisma } from "@/lib/db";
import { assertFields } from "@/lib/request-validation";
import { ServiceError } from "@/lib/service-error";
import { normalizeRolePreferenceSettings } from "../model";

function validRole(value: unknown): value is typeof ROLES[number] {
  return ROLES.some(role => role === value);
}

function integer(value: unknown, min: number, max: number, name: string) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new ServiceError("VALIDATION_ERROR", name + "无效");
  }
  return value;
}

export function parsePreferences(input: unknown) {
  if (!Array.isArray(input) || input.length !== ROLES.length) {
    throw new ServiceError("VALIDATION_ERROR", "必须为全部5个分路设置偏好");
  }
  const roles = new Set<string>(), priorities = new Set<number>();
  return normalizeRolePreferenceSettings(input.map((item: unknown) => {
    assertFields(item, ["role_type", "preference_rank", "role_rank", "peak_score", "peak_rank"]);
    const role = item.role_type;
    const priority = integer(item.preference_rank, 1, ROLES.length, "分路顺序");
    if (!validRole(role) || roles.has(role) || priorities.has(priority)) {
      throw new ServiceError("VALIDATION_ERROR", "分路或顺序重复、无效");
    }
    roles.add(role);
    priorities.add(priority);
    return {
      roleType: role, preferenceRank: priority,
      roleRank: integer(item.role_rank ?? 0, 0, 10, "当前段位"),
      peakRank: integer(item.peak_rank ?? 0, 0, 10, "历史最高段位"),
      peakScore: integer(item.peak_score ?? 0, 0, 2_147_483_647, "巅峰分数"),
    };
  }));
}

export async function getPreferences(userId: number) {
  const prefs = await prisma.rolePreference.findMany({
    where: { userId },
    orderBy: { preferenceRank: "asc" },
    select: { roleType: true, preferenceRank: true, roleRank: true, peakRank: true, peakScore: true },
  });
  return { preferences: normalizeRolePreferenceSettings(prefs) };
}

export async function savePreferences(userId: number, input: unknown) {
  const normalized = parsePreferences(input);
  await prisma.$transaction(normalized.map(({ roleType, ...data }) => prisma.rolePreference.upsert({
    where: { userId_roleType: { userId, roleType } },
    update: data, create: { userId, roleType, ...data },
  })));
  return { ok: true };
}

const powerSelect = { id: true, roleType: true, heroId: true, heroName: true, powerScore: true } as const;

export async function getPowers(userId: number) {
  const powers = await prisma.heroPower.findMany({ where: { userId }, select: powerSelect, orderBy: { id: "asc" } });
  return { heroPowers: Object.groupBy(powers, entry => entry.roleType) };
}

export function parsePower(input: Record<string, unknown>) {
  const { roleType, heroName } = input;
  if (!validRole(roleType) || typeof heroName !== "string" || !heroName.trim() || heroName.trim().length > 64) {
    throw new ServiceError("VALIDATION_ERROR", "英雄名称或分路无效");
  }
  const heroId = integer(input.heroId, 1, 2_147_483_647, "英雄 ID");
  if (typeof input.powerScore !== "number") throw new ServiceError("VALIDATION_ERROR", "英雄战力无效");
  try {
    return { roleType, heroId, heroName: heroName.trim(), powerScore: normalizeHeroPowerScore(input.powerScore) };
  } catch {
    throw new ServiceError("VALIDATION_ERROR", "英雄战力必须是 1-999999 的整数");
  }
}

export async function addPower(userId: number, input: Record<string, unknown>) {
  const power = parsePower(input);
  try {
    return await prisma.$transaction(async tx => {
      const current = await tx.heroPower.findMany({
        where: { userId, roleType: power.roleType }, select: { heroId: true }, take: 3,
      });
      if (current.some(row => row.heroId === power.heroId)) {
        throw new ServiceError("CONFLICT", "同一分路不能重复添加同一英雄");
      }
      if (current.length >= 3) throw new ServiceError("VALIDATION_ERROR", "每个分路最多3个英雄");
      const hero = await tx.hero.findUnique({ where: { heroId: power.heroId }, select: { name: true } });
      if (!hero) throw new ServiceError("VALIDATION_ERROR", "英雄不存在，请刷新图鉴");
      return tx.heroPower.create({
        data: { ...power, userId, heroName: hero.name }, select: powerSelect,
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
      throw new ServiceError("CONFLICT", "英雄战力已发生变化，请刷新后重试");
    }
    throw error;
  }
}

export async function removePower(userId: number, id: number) {
  const { count } = await prisma.heroPower.deleteMany({ where: { id, userId } });
  if (!count) throw new ServiceError("NOT_FOUND", "战力记录不存在");
  return { ok: true };
}

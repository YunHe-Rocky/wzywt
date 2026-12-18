import { normalizeHeroPowerScore, ROLES } from "@/core/game";
import { roomTransaction } from "./access";
import { PermissionError } from "@/lib/permissions";
import { ServiceError } from "@/lib/service-error";
import { reconcileOrDeleteTournament } from "./lifecycle";

function userIdFrom(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > 2_147_483_647) {
    throw new ServiceError("VALIDATION_ERROR", "目标用户无效");
  }
  return value;
}

export async function manageTournamentAdministrator(tournamentId: number, userId: number, input: { targetUserId?: unknown; action?: unknown }) {
  const targetUserId = userIdFrom(input.targetUserId);
  const { action } = input;
  if (action !== "promote" && action !== "demote") throw new ServiceError("VALIDATION_ERROR", "管理操作参数无效");
  await roomTransaction(async (tx) => {
    const owner = await tx.tournamentAdmin.findUnique({ where: { tournamentId_userId: { tournamentId, userId } }, select: { role: true } });
    if (owner?.role !== "owner") throw new PermissionError();
    const target = await tx.tournamentAdmin.findUnique({ where: { tournamentId_userId: { tournamentId, userId: targetUserId } }, select: { role: true } });
    if (target?.role === "owner") throw new ServiceError("VALIDATION_ERROR", "不能修改房主权限");
    if (action === "promote") {
      const member = await tx.tournamentPlayer.findUnique({
        where: { tournamentId_userId: { tournamentId, userId: targetUserId } },
        select: { isTemporary: true, isSpectator: true, user: { select: { isTemporary: true, banned: true, deletedAt: true } } },
      });
      if (!member || member.isTemporary || member.isSpectator || member.user.isTemporary || member.user.banned || member.user.deletedAt) {
        throw new ServiceError("VALIDATION_ERROR", "只能将本房间的正式选手设为管理员");
      }
      await tx.tournamentAdmin.upsert({
        where: { tournamentId_userId: { tournamentId, userId: targetUserId } },
        update: { role: "co_owner" },
        create: { tournamentId, userId: targetUserId, role: "co_owner" },
      });
    } else {
      await tx.tournamentAdmin.deleteMany({ where: { tournamentId, userId: targetUserId, role: "co_owner" } });
    }
  });
}

export async function kickTournamentMember(tournamentId: number, userId: number, target: unknown) {
  const targetUserId = userIdFrom(target);
  await roomTransaction(async (tx) => {
    const actor = await tx.tournamentAdmin.findUnique({ where: { tournamentId_userId: { tournamentId, userId } } });
    if (!actor || !["owner", "co_owner"].includes(actor.role)) throw new PermissionError();
    const memberKey = { tournamentId_userId: { tournamentId, userId: targetUserId } };
    const targetAdmin = await tx.tournamentAdmin.findUnique({ where: memberKey, select: { role: true } });
    if (targetAdmin?.role === "owner") throw new ServiceError("VALIDATION_ERROR", "不能踢出房主");
    if (targetAdmin && actor.role !== "owner") throw new PermissionError();
    const member = await tx.tournamentPlayer.findUnique({
      where: memberKey,
      select: { isSpectator: true, tournament: { select: { status: true, splitResult: true } } },
    });
    if (!member) throw new ServiceError("NOT_FOUND", "该成员已不在房间");
    if (!member.isSpectator && (member.tournament.status === "completed" || member.tournament.splitResult !== null)) {
      throw new ServiceError("CONFLICT", "赛事已分队，不能移除参赛选手");
    }
    const demote = targetAdmin?.role === "co_owner";
    if (demote) await tx.tournamentAdmin.delete({ where: memberKey });
    await tx.tournamentPlayer.delete({ where: memberKey });
    await tx.tempPlayerApplication.deleteMany({ where: { tournamentId, applicantId: targetUserId, status: "pending" } });
    await tx.adminOperation.create({
      data: { tournamentId, adminId: userId, action: demote ? "demote_and_kick" : "kick", targetId: targetUserId },
    });
    await reconcileOrDeleteTournament(tx, tournamentId);
  });
}

export async function leaveTournament(tournamentId: number, userId: number) {
  await roomTransaction(async (tx) => {
    const room = await tx.tournament.findUnique({
      where: { id: tournamentId }, select: { status: true, splitResult: true, deadline: true },
    });
    const canLeave = room?.splitResult === null && (
      room.status === "recruiting" || (room.status === "locked" && room.deadline.getTime() > Date.now())
    );
    if (!canLeave) throw new ServiceError("VALIDATION_ERROR", "赛事已截止");
    const memberKey = { tournamentId_userId: { tournamentId, userId } };
    const admin = await tx.tournamentAdmin.findUnique({ where: memberKey, select: { role: true } });
    if (admin?.role === "owner") throw new ServiceError("VALIDATION_ERROR", "房主不能退出，请取消赛事");
    const removed = await tx.tournamentPlayer.deleteMany({ where: { tournamentId, userId } });
    if (!removed.count) throw new ServiceError("NOT_FOUND", "你已不在房间");
    if (admin) await tx.tournamentAdmin.delete({ where: memberKey });
    await tx.tempPlayerApplication.deleteMany({ where: { tournamentId, applicantId: userId, status: "pending" } });
    await reconcileOrDeleteTournament(tx, tournamentId);
  });
}

interface TemporaryHeroPower { roleType: string; heroId: number; heroName: string; powerScore: number }

function parseTemporaryHeroPowers(input: unknown): TemporaryHeroPower[] {
  if (!Array.isArray(input) || input.length > 15) throw new ServiceError("VALIDATION_ERROR", "英雄战力必须是最多15项的数组");
  const seen = new Set<string>();
  return input.map((value: unknown) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ServiceError("VALIDATION_ERROR", "英雄战力格式无效");
    const { roleType, heroId, heroName, powerScore } = value as Record<string, unknown>;
    if (typeof roleType !== "string" || !ROLES.includes(roleType as (typeof ROLES)[number])
      || typeof heroId !== "number" || !Number.isInteger(heroId) || heroId <= 0 || heroId > 2_147_483_647
      || (heroName !== undefined && (typeof heroName !== "string" || heroName.trim().length > 64))
      || typeof powerScore !== "number") throw new ServiceError("VALIDATION_ERROR", "英雄战力参数无效");
    const key = `${roleType}:${heroId}`;
    if (seen.has(key)) throw new ServiceError("VALIDATION_ERROR", "同一分路不能重复填写同一英雄");
    seen.add(key);
    let score: number;
    try { score = normalizeHeroPowerScore(powerScore); }
    catch { throw new ServiceError("VALIDATION_ERROR", "英雄战力必须是 1-999999 的整数"); }
    return { roleType, heroId, heroName: typeof heroName === "string" ? heroName.trim() : "", powerScore: score };
  });
}

export async function addTemporaryPlayerHeroPowers(tournamentId: number, userId: number, input: { targetUserId?: unknown; heroPowers?: unknown }) {
  const targetUserId = userIdFrom(input.targetUserId);
  const powers = parseTemporaryHeroPowers(input.heroPowers);
  await roomTransaction(async (tx) => {
    const admin = await tx.tournamentAdmin.findUnique({ where: { tournamentId_userId: { tournamentId, userId } }, select: { role: true } });
    if (!admin || !["owner", "co_owner"].includes(admin.role)) throw new PermissionError();
    const member = await tx.tournamentPlayer.findUnique({
      where: { tournamentId_userId: { tournamentId, userId: targetUserId } },
      select: { isTemporary: true, user: { select: { isTemporary: true } } },
    });
    if (!member?.isTemporary || !member.user.isTemporary) throw new PermissionError();
    const existing = await tx.heroPower.findMany({ where: { userId: targetUserId }, select: { roleType: true, heroId: true } });
    for (const role of ROLES) {
      if (existing.filter((power) => power.roleType === role).length + powers.filter((power) => power.roleType === role).length > 3) {
        throw new ServiceError("VALIDATION_ERROR", "每个分路最多3个英雄");
      }
    }
    if (powers.some((power) => existing.some((saved) => saved.roleType === power.roleType && saved.heroId === power.heroId))) {
      throw new ServiceError("CONFLICT", "该分路已填写此英雄，请刷新后重试");
    }
    if (powers.length) {
      const ids = [...new Set(powers.map(power => power.heroId))];
      const heroes = await tx.hero.findMany({ where: { heroId: { in: ids } }, select: { heroId: true, name: true } });
      const names = new Map(heroes.map(hero => [hero.heroId, hero.name]));
      if (names.size !== ids.length) throw new ServiceError("VALIDATION_ERROR", "英雄不存在");
      await tx.heroPower.createMany({ data: powers.map(power => ({ userId: targetUserId, ...power, heroName: names.get(power.heroId)! })) });
    }
  });
}

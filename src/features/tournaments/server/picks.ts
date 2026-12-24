import { ROLES } from "@/core/game";
import { requireRoomAdmin, roomTransaction } from "./access";
import { prisma } from "@/lib/db";
import { PermissionError } from "@/lib/permissions";
import { ServiceError } from "@/lib/service-error";

/** Lineups belong to a room; a cookie's presence alone never grants access. */
export async function getTournamentPicksForUser(tournamentId: number, userId: number) {
  const tournament = await prisma.tournament.findUnique({
    where: { id: tournamentId },
    select: {
      players: { where: { userId }, select: { id: true } },
      admins: { where: { userId }, select: { id: true } },
    },
  });
  if (!tournament) throw new ServiceError("NOT_FOUND", "赛事不存在");
  if (!tournament.players.length && !tournament.admins.length) throw new PermissionError();

  const picks = await prisma.tournamentPick.findMany({
    where: { tournamentId },
    orderBy: { team: "asc" },
  });
  const heroIds = Array.from(new Set(picks.map((pick) => pick.heroId)));
  const heroes = await prisma.hero.findMany({
    where: { heroId: { in: heroIds } },
    select: { heroId: true, name: true },
  });
  const heroMap = new Map(heroes.map((hero) => [hero.heroId, hero]));
  return picks.map((pick) => ({ ...pick, heroName: heroMap.get(pick.heroId)?.name || "?" }));
}

function isId(id: unknown): id is number {
  return typeof id === "number" && Number.isInteger(id) && id > 0 && id <= 2_147_483_647;
}

export function parsePick(body: Record<string, unknown>) {
  const { targetUserId, heroId, equipIds, team, roleType } = body;
  if (targetUserId !== undefined && !isId(targetUserId)) throw new ServiceError("VALIDATION_ERROR", "目标用户无效");
  if (heroId !== undefined && !isId(heroId)) throw new ServiceError("VALIDATION_ERROR", "英雄参数无效");
  if (team !== undefined && team !== "red" && team !== "blue") throw new ServiceError("VALIDATION_ERROR", "队伍参数无效");
  if (roleType !== undefined && !ROLES.some(lane => lane === roleType)) throw new ServiceError("VALIDATION_ERROR", "无效分路");
  if (equipIds !== undefined && (!Array.isArray(equipIds) || equipIds.length > 24 ||
    !equipIds.every(isId) || new Set(equipIds).size !== equipIds.length)) {
    throw new ServiceError("VALIDATION_ERROR", "请选择最多 24 件不重复的装备");
  }
  if (heroId === undefined && equipIds === undefined) throw new ServiceError("VALIDATION_ERROR", "请选择英雄或装备");
  return { targetUserId, heroId, equipIds, team, roleType };
}

export function assignedSlot(split: unknown, userId: number) {
  const found: { team: "red" | "blue"; roleType: string }[] = [];
  if (split && typeof split === "object" && "teamRed" in split && "teamBlue" in split) {
    for (const [team, slots] of [["red", split.teamRed], ["blue", split.teamBlue]] as const) {
      if (!Array.isArray(slots)) continue;
      for (const slot of slots) {
        if (slot?.userId !== userId) continue;
        const roleType = ROLES.find(lane => lane === (slot.assignedRole ?? slot.roleType));
        if (roleType) found.push({ team, roleType });
      }
    }
  }
  if (found.length !== 1) throw new ServiceError("CONFLICT", "未找到唯一的分队位置，请刷新房间");
  return found[0];
}

export function saveTournamentPick(tournamentId: number, actorId: number, input: Record<string, unknown>) {
  const pick = parsePick(input);
  const userId = pick.targetUserId ?? actorId;
  const key = { tournamentId_userId: { tournamentId, userId } };
  return roomTransaction(async tx => {
    const target = await tx.tournamentPlayer.findUnique({
      where: key, select: {
        isSpectator: true, isTemporary: true, user: { select: { isTemporary: true, deletedAt: true, banned: true } },
        tournament: { select: { status: true, splitResult: true } },
      },
    });
    if (!target || target.isSpectator || target.user.deletedAt || target.user.banned) throw new PermissionError();
    if (userId !== actorId) {
      if (!target.isTemporary || !target.user.isTemporary || await requireRoomAdmin(tx, tournamentId, actorId) !== "owner") {
        throw new PermissionError();
      }
    } else if (target.isTemporary || target.user.isTemporary) throw new PermissionError();

    if (target.tournament.status === "finished") throw new ServiceError("CONFLICT", "赛事已结束");
    const slot = assignedSlot(target.tournament.splitResult, userId);
    if ((pick.team !== undefined && pick.team !== slot.team) || (pick.roleType !== undefined && pick.roleType !== slot.roleType)) {
      throw new ServiceError("CONFLICT", "队伍或分路与分队结果不一致，请刷新房间");
    }

    const existing = await tx.tournamentPick.findUnique({ where: key, select: { heroId: true } });
    const heroId = pick.heroId ?? existing?.heroId;
    if (!heroId) throw new ServiceError("VALIDATION_ERROR", "请先选择英雄");
    const hero = await tx.hero.findUnique({ where: { heroId }, select: { roleType: true } });
    if (!hero) throw new ServiceError("VALIDATION_ERROR", "英雄不存在");
    const override = await tx.heroLaneOverride.findUnique({ where: { heroId }, select: { roleType: true } });
    if ((override?.roleType ?? hero.roleType) !== slot.roleType && !await tx.heroSecondaryLane.findUnique({
      where: { heroId_roleType: { heroId, roleType: slot.roleType } }, select: { id: true },
    })) throw new ServiceError("VALIDATION_ERROR", "该英雄不属于当前分路");
    if (pick.equipIds?.length && await tx.equipment.count({ where: { itemId: { in: pick.equipIds } } }) !== pick.equipIds.length) {
      throw new ServiceError("VALIDATION_ERROR", "装备不存在");
    }
    await tx.tournamentPick.upsert({
      where: key,
      create: { tournamentId, userId, ...slot, heroId, equipJson: pick.equipIds ?? [] },
      update: { ...slot, heroId, equipJson: pick.equipIds },
    });
    return { ok: true };
  });
}

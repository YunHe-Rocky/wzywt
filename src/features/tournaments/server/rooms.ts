import { randomInt } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { PermissionError } from "@/lib/permissions";
import { ServiceError } from "@/lib/service-error";
import {
  canViewTournamentMemberIdentity, effectiveTournamentStatus, normalizeTournamentDraft,
  TournamentValidationError, TOURNAMENT_CAPACITY,
} from "@/features/tournaments/model";
import { requireRoomAdmin, roomTransaction } from "./access";
import { reconcileTournamentCapacity } from "./capacity";

function parseDraft(body: Record<string, unknown>, partial = false) {
  try {
    const draft = normalizeTournamentDraft(body, { partial });
    if (draft.deadline && draft.deadline.getUTCFullYear() > 9999) throw new TournamentValidationError("截止时间超出范围");
    return draft;
  } catch (error) {
    if (error instanceof TournamentValidationError) throw new ServiceError("VALIDATION_ERROR", error.message);
    throw error;
  }
}

export async function createRoom(userId: number, body: Record<string, unknown>) {
  const draft = parseDraft(body);
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const tournament = await prisma.tournament.create({
        data: {
          name: draft.name!, code: String(randomInt(100_000, 1_000_000)), deadline: draft.deadline!,
          isPublic: draft.isPublic!, announcement: draft.announcement ?? null,
          admins: { create: { userId, role: "owner" } },
          players: { create: { userId, isSpectator: false } },
        },
        include: { admins: true, _count: { select: { players: true } } },
      });
      return { tournament };
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    }
  }
  throw new ServiceError("CONFLICT", "房间号分配失败，请重试");
}

export async function getRoom(tournamentId: number, userId: number) {
  const count = { select: { players: { where: { isSpectator: false } } } };
  const member = await prisma.tournament.findFirst({
    where: { id: tournamentId, OR: [
      { players: { some: { userId } } },
      { admins: { some: { userId, role: { in: ["owner", "co_owner"] } } } },
    ] },
    include: {
      players: { include: { user: { select: { id: true, username: true, avatar: true, gameNickname: true } } } },
      admins: { include: { user: { select: { id: true, username: true } } } },
      _count: count,
    },
  });
  if (!member) {
    const preview = await prisma.tournament.findUnique({
      where: { id: tournamentId },
      select: { id: true, name: true, code: true, deadline: true, status: true, isPublic: true, announcement: true, splitResult: true, _count: count },
    });
    if (!preview) throw new ServiceError("NOT_FOUND", "赛事不存在");
    if (!preview.isPublic || preview.status !== "recruiting" || preview.splitResult !== null) throw new PermissionError();
    const { _count, ...room } = preview;
    return {
      tournament: { ...room, playerCount: _count.players, players: [], admins: [], applications: [] },
      splitResult: null, isVisitor: true, canViewMemberIdentity: false,
    };
  }

  const canViewMemberIdentity = canViewTournamentMemberIdentity(member.admins.find(admin => admin.userId === userId)?.role);
  const applications = canViewMemberIdentity ? await prisma.tempPlayerApplication.findMany({
    where: {
      tournamentId, status: "pending",
      tournament: { admins: { some: { userId, role: { in: ["owner", "co_owner"] } } } },
    },
    include: { applicant: { select: { id: true, username: true } } },
  }) : [];
  const status = effectiveTournamentStatus(member.status, member.splitResult !== null);
  return {
    tournament: { ...member, applications, status, playerCount: member._count.players },
    splitResult: member.splitResult, isVisitor: false, canViewMemberIdentity,
  };
}

async function checkExtension(tx: Prisma.TransactionClient, tournamentId: number, userId: number, role: string, deadline: Date) {
  const room = await tx.tournament.findUnique({
    where: { id: tournamentId },
    select: { deadline: true, status: true, splitResult: true, _count: { select: { players: { where: { isSpectator: false } } } } },
  });
  if (!room) throw new ServiceError("NOT_FOUND", "赛事不存在");
  if (room.splitResult !== null || !["locked", "recruiting"].includes(room.status)) {
    throw new ServiceError("CONFLICT", "已完成分队，不能延长报名");
  }
  if (deadline.getTime() <= Math.max(Date.now(), room.deadline.getTime())) {
    throw new ServiceError("VALIDATION_ERROR", "新截止时间必须晚于当前截止时间");
  }
  if (room._count.players >= TOURNAMENT_CAPACITY) throw new ServiceError("CONFLICT", "房间已满员，无需延长报名");
  if (role === "co_owner" && await tx.adminOperation.findFirst({
    where: { tournamentId, action: "extend", createdAt: { gte: new Date(Date.now() - 5 * 60 * 1000) },
      admin: { tournamentAdmins: { some: { tournamentId, role: "owner" } } } },
    select: { id: true },
  })) throw new ServiceError("CONFLICT", "房主5分钟内执行过此操作，请稍后再试");
  await tx.adminOperation.create({ data: { tournamentId, adminId: userId, action: "extend" } });
}

export function updateRoom(tournamentId: number, userId: number, body: Record<string, unknown>) {
  const draft = parseDraft(body, true);
  return roomTransaction(async tx => {
    const role = await requireRoomAdmin(tx, tournamentId, userId);
    if (draft.deadline) await checkExtension(tx, tournamentId, userId, role, draft.deadline);
    const updated = await tx.tournament.update({ where: { id: tournamentId }, data: draft });
    const capacity = await reconcileTournamentCapacity(tx, tournamentId);
    return { tournament: { ...updated, status: capacity?.status ?? updated.status } };
  });
}

export async function extendRoom(tournamentId: number, userId: number, deadline: unknown) {
  const { tournament } = await updateRoom(tournamentId, userId, { deadline });
  return { ok: true, deadline: tournament.deadline.toISOString(), status: tournament.status };
}

export function deleteRoom(tournamentId: number, actor: { userId: number; role: string }) {
  return roomTransaction(async tx => {
    if (actor.role === "admin") {
      const currentAdmin = await tx.user.findUnique({ where: { id: actor.userId, deletedAt: null, banned: false, isTemporary: false }, select: { role: true } });
      if (currentAdmin?.role !== "admin") throw new PermissionError();
    } else if (await requireRoomAdmin(tx, tournamentId, actor.userId) !== "owner") {
      throw new PermissionError();
    }
    const removed = await tx.tournament.deleteMany({ where: { id: tournamentId, matches: { none: {} } } });
    if (!removed.count) throw new ServiceError("CONFLICT", "房间已归档或已删除，无法取消");
    return { ok: true };
  });
}

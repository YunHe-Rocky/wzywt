import type { Prisma } from "@prisma/client";
import { PermissionError } from "@/lib/permissions";
import { ServiceError } from "@/lib/service-error";
import { requireRoomAdmin, roomTransaction } from "./access";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import {
  effectiveTournamentStatus,
  isTournamentRegistrationWindowOpen,
  resolveRecruitmentStatus,
  TOURNAMENT_CAPACITY,
} from "@/features/tournaments/model";

export { TOURNAMENT_CAPACITY } from "@/features/tournaments/model";

type TournamentDatabase = Prisma.TransactionClient | typeof prisma;

export async function assertCanAddPlayer(
  tx: Prisma.TransactionClient,
  tournamentId: number,
  userId?: number,
  code?: string,
): Promise<number> {
  const tournament = await tx.tournament.findUnique({
    where: { id: tournamentId },
    select: { status: true, deadline: true, splitResult: true, isPublic: true, code: true },
  });
  if (!tournament) {
    throw new ServiceError("NOT_FOUND", "赛事不存在");
  }
  if (userId !== undefined && !tournament.isPublic && (!code || code.toLowerCase() !== tournament.code.toLowerCase())) {
    throw new PermissionError();
  }
  const status = effectiveTournamentStatus(tournament.status, tournament.splitResult !== null);
  if (!isTournamentRegistrationWindowOpen(status, tournament.deadline)) {
    throw new ServiceError("VALIDATION_ERROR", "赛事已截止报名");
  }

  if (userId !== undefined) {
    const existing = await tx.tournamentPlayer.findUnique({
      where: { tournamentId_userId: { tournamentId, userId } },
      select: { id: true },
    });
    if (existing) {
      throw new ServiceError("CONFLICT", "你已在赛事中");
    }
  }

  const playerCount = await tx.tournamentPlayer.count({
    where: { tournamentId, isSpectator: false },
  });
  if (playerCount >= TOURNAMENT_CAPACITY) {
    throw new ServiceError("CONFLICT", "赛事已满员，报名自动截止");
  }
  return playerCount;
}

async function lockWhenFull(
  tx: Prisma.TransactionClient,
  tournamentId: number,
  playerCount: number,
): Promise<void> {
  if (playerCount < TOURNAMENT_CAPACITY) return;
  await tx.tournament.updateMany({
    where: { id: tournamentId, status: "recruiting" },
    data: { status: "locked" },
  });
}

export async function addRegisteredTournamentPlayer(
  tournamentId: number,
  userId: number,
  code?: string,
) {
  return roomTransaction(async (tx) => {
    const playerCount = await assertCanAddPlayer(tx, tournamentId, userId, code);
    const player = await tx.tournamentPlayer.create({
      data: { tournamentId, userId, isSpectator: false },
      include: { user: { select: { id: true, username: true } } },
    });
    await lockWhenFull(tx, tournamentId, playerCount + 1);
    return player;
  });
}

interface AddTemporaryPlayerInput {
  actorId: number;
  tournamentId: number;
  tempName?: string | null;
  applicationId?: number;
}

export async function addTemporaryTournamentPlayer({
  actorId, tournamentId,
  tempName,
  applicationId,
}: AddTemporaryPlayerInput) {
  return roomTransaction(async (tx) => {
    await requireRoomAdmin(tx, tournamentId, actorId);
    let displayName = tempName?.trim() || null;
    if (applicationId !== undefined) {
      const application = await tx.tempPlayerApplication.findFirst({
        where: { id: applicationId, tournamentId, status: "pending" },
        select: { tempName: true },
      });
      if (!application) {
        throw new ServiceError("NOT_FOUND", "申请不存在或已处理");
      }
      displayName = application.tempName?.trim() || displayName;
    }

    const playerCount = await assertCanAddPlayer(tx, tournamentId);
    const internalUsername = [
      "temp",
      tournamentId,
      randomBytes(8).toString("hex"),
    ].join("_").slice(0, 32);
    const tempUser = await tx.user.create({
      data: { username: internalUsername, passwordHash: "", isTemporary: true },
    });
    const player = await tx.tournamentPlayer.create({
      data: {
        tournamentId,
        userId: tempUser.id,
        isTemporary: true,
        tempName: displayName,
        isSpectator: false,
      },
    });
    if (applicationId !== undefined) {
      await tx.tempPlayerApplication.update({
        where: { id: applicationId, tournamentId, status: "pending" },
        data: { status: "approved" },
      });
    }
    await lockWhenFull(tx, tournamentId, playerCount + 1);
    return player;
  });
}

export async function reconcileTournamentCapacity(
  database: TournamentDatabase,
  tournamentId: number,
  now: Date = new Date(),
): Promise<{ playerCount: number; status: string } | null> {
  const [tournament, playerCount] = await Promise.all([
    database.tournament.findUnique({
      where: { id: tournamentId },
      select: { status: true, deadline: true, splitResult: true },
    }),
    database.tournamentPlayer.count({
      where: { tournamentId, isSpectator: false },
    }),
  ]);
  if (!tournament) return null;
  if (
    tournament.splitResult !== null
    || !["recruiting", "locked"].includes(tournament.status)
  ) {
    return { playerCount, status: tournament.status };
  }

  const status = resolveRecruitmentStatus({
    currentStatus: tournament.status,
    playerCount,
    deadline: tournament.deadline,
    hasSplitResult: tournament.splitResult !== null,
    now,
  });

  if (status !== tournament.status) {
    await database.tournament.update({
      where: { id: tournamentId },
      data: { status },
    });
  }
  return { playerCount, status };
}

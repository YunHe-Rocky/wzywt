import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { TEMPORARY_CLEANUP_STATUSES } from "@/features/tournaments/model";
import { deleteOrphanedTournaments } from "./lifecycle";

export interface LockedTournament {
  id: number;
  name: string;
  playerCount: number;
  removedTemporaryPlayers: number;
}

export async function lockExpiredTournaments(now: Date = new Date()): Promise<LockedTournament[]> {
  await deleteOrphanedTournaments();
  const temporaryPlayer = { isTemporary: true, user: { isTemporary: true } };
  const eligible: Prisma.TournamentWhereInput = {
    deadline: { lte: now },
    splitResult: { equals: Prisma.DbNull },
    OR: [
      { status: TEMPORARY_CLEANUP_STATUSES[0] },
      { status: TEMPORARY_CLEANUP_STATUSES[1], players: { some: temporaryPlayer } },
    ],
  };
  const candidates = await prisma.tournament.findMany({ where: eligible, select: { id: true } });
  const locked: LockedTournament[] = [];
  for (const { id } of candidates) {
    const result = await prisma.$transaction(async (tx) => {
      // A split may have committed since the scan. Check eligibility in the same
      // serializable transaction that removes the temporary roster entries.
      const room = await tx.tournament.findFirst({
        where: { ...eligible, id },
        select: {
          name: true,
          players: { where: temporaryPlayer, select: { userId: true } },
        },
      });
      if (!room) return null;
      await tx.tournament.update({ where: { id }, data: { status: "locked" } });
      const temporaryIds = room.players.map(({ userId }) => userId);
      if (temporaryIds.length) {
        await tx.tournamentPlayer.deleteMany({ where: { tournamentId: id, userId: { in: temporaryIds } } });
        await tx.user.deleteMany({ where: { id: { in: temporaryIds }, isTemporary: true, tournamentPlayers: { none: {} } } });
      }
      const playerCount = await tx.tournamentPlayer.count({ where: { tournamentId: id, isSpectator: false } });
      return { id, name: room.name, playerCount, removedTemporaryPlayers: temporaryIds.length };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (result) locked.push(result);
  }
  return locked;
}

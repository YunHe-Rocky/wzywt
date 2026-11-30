import { effectiveTournamentStatus, isTournamentRegistrationWindowOpen, TOURNAMENT_CAPACITY } from "@/features/tournaments/model";
import { prisma } from "@/lib/db";

export async function getJoinRoomPreview(userId: number, code: string) {
  const tournament = await prisma.tournament.findUnique({
    where: { code },
    select: {
      id: true, code: true, name: true, deadline: true, status: true, splitResult: true,
      isPublic: true, announcement: true,
      players: { where: { userId }, select: { id: true }, take: 1 },
      _count: { select: { players: { where: { isSpectator: false } } } },
    },
  });
  if (!tournament) return null;

  const { players, _count, splitResult, ...room } = tournament;
  const existing = players.length > 0;
  const playerCount = _count.players;
  const status = effectiveTournamentStatus(room.status, splitResult !== null);
  const full = playerCount >= TOURNAMENT_CAPACITY;
  const canJoin = !full && isTournamentRegistrationWindowOpen(status, room.deadline);
  return {
    room: { ...room, status, deadline: room.deadline.toISOString(), playerCount },
    existing,
    canJoin,
    unavailableReason: existing || canJoin ? null : (full ? "房间已满员，报名自动截止" : "房间报名已截止"),
  };
}

import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { singleQuery, readJsonObject } from "@/lib/request-validation";
import { createRoom } from "@/features/tournaments/server/rooms";
import { listTournamentLobbyForUser } from "@/features/tournaments/server/list";

export const dynamic = "force-dynamic";

export const GET = withRequestCapacity(function handleGET(request: Request) {
  return respondJson(request, "tournaments.list", async () => {
    const { userId } = await requireAuth();
    const query = new URL(request.url).searchParams;
    return listTournamentLobbyForUser(userId, {
      tournaments: singleQuery(query, "tournamentCursor"),
      publicTournaments: singleQuery(query, "publicTournamentCursor"),
    });
  });
});

export const POST = withRequestCapacity(function handlePOST(request: Request) {
  return respondJson(request, "tournaments.create", async () => {
    const { userId } = await requireAuth();
    return createRoom(userId, await readJsonObject(request, ["name", "deadline", "isPublic", "announcement"], 16_384));
  });
});

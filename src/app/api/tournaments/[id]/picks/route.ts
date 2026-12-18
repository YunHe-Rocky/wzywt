import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";
import { getTournamentPicksForUser, saveTournamentPick } from "@/features/tournaments/server/picks";

export const dynamic = "force-dynamic";

export const GET = withRequestCapacity(function handleGET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "tournaments.picks.list", async () => {
    const { userId } = await requireAuth();
    const id = parseRouteId((await params).id, "赛事 ID");
    return { picks: await getTournamentPicksForUser(id, userId) };
  });
});

export const PUT = withRequestCapacity(function handlePUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "tournaments.picks.update", async () => {
    const { userId } = await requireAuth();
    const id = parseRouteId((await params).id, "赛事 ID");
    const body = await readJsonObject(request, ["targetUserId", "team", "roleType", "heroId", "equipIds"]);
    return saveTournamentPick(id, userId, body);
  });
});

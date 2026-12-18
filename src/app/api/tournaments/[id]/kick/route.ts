import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { kickTournamentMember } from "@/features/tournaments/server/management";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

export const POST = withRequestCapacity(function handlePOST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "tournaments.kick", async () => {
    const { userId } = await requireAuth();
    const id = parseRouteId((await params).id, "赛事 ID");
    const body = await readJsonObject(request, ["targetUserId"], 1024);
    await kickTournamentMember(id, userId, body.targetUserId);
    return { ok: true };
  });
});

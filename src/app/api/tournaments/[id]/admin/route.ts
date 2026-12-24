import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { manageTournamentAdministrator } from "@/features/tournaments/server/management";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

export const POST = withRequestCapacity(function handlePOST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "tournaments.admin", async () => {
    const { userId } = await requireAuth();
    const id = parseRouteId((await params).id, "赛事 ID");
    const body = await readJsonObject(request, ["targetUserId", "action"], 1024);
    await manageTournamentAdministrator(id, userId, body);
    return { ok: true };
  });
});

import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";
import { addTemporaryPlayer } from "@/features/tournaments/server/membership";
import { addTemporaryPlayerHeroPowers } from "@/features/tournaments/server/management";

export const dynamic = "force-dynamic";

export const POST = withRequestCapacity(function handlePOST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "tournaments.temporary-player.add", async () => {
    const { userId } = await requireAuth();
    const id = parseRouteId((await params).id, "赛事 ID");
    const { tempName } = await readJsonObject(request, ["tempName"]);
    return addTemporaryPlayer(id, userId, tempName);
  });
});

export const PUT = withRequestCapacity(function handlePUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "tournaments.temporary-player.powers", async () => {
    const { userId } = await requireAuth();
    const id = parseRouteId((await params).id, "赛事 ID");
    const body = await readJsonObject(request, ["targetUserId", "heroPowers"], 8192);
    await addTemporaryPlayerHeroPowers(id, userId, body);
    return { ok: true };
  });
});

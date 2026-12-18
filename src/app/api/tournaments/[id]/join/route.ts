import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";
import { joinRoom } from "@/features/tournaments/server/membership";

export const dynamic = "force-dynamic";

export const POST = withRequestCapacity(function handlePOST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "tournaments.join", async () => {
    const { userId } = await requireAuth();
    const id = parseRouteId((await params).id, "赛事 ID");
    const { code } = request.body && request.headers.get("content-length") !== "0"
      ? await readJsonObject(request, ["code"], 1024) : {};
    return joinRoom(id, userId, code);
  });
});

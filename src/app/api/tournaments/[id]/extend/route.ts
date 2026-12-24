import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";
import { extendRoom } from "@/features/tournaments/server/rooms";

export const dynamic = "force-dynamic";

export const POST = withRequestCapacity(function handlePOST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "tournaments.extend", async () => {
    const { userId } = await requireAuth();
    const id = parseRouteId((await params).id, "赛事 ID");
    const { newDeadline } = await readJsonObject(request, ["newDeadline"]);
    return extendRoom(id, userId, newDeadline);
  });
});

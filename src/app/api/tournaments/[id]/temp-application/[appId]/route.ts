import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";
import { reviewApplication } from "@/features/tournaments/server/membership";

export const dynamic = "force-dynamic";

export const PUT = withRequestCapacity(function handlePUT(request: Request, { params }: { params: Promise<{ id: string; appId: string }> }) {
  return respondJson(request, "tournaments.application.review", async () => {
    const { userId } = await requireAuth();
    const id = parseRouteId((await params).id, "赛事 ID");
    const appId = parseRouteId((await params).appId, "申请 ID");
    const { status } = await readJsonObject(request, ["status"]);
    return reviewApplication(id, userId, appId, status);
  });
});

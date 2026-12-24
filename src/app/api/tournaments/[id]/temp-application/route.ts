import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";
import { pendingApplications, submitApplication } from "@/features/tournaments/server/membership";

export const dynamic = "force-dynamic";

export const GET = withRequestCapacity(function handleGET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "tournaments.application.pending", async () => {
    const { userId } = await requireAuth();
    const id = parseRouteId((await params).id, "赛事 ID");
    return pendingApplications(id, userId);
  });
});

export const POST = withRequestCapacity(function handlePOST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "tournaments.application.submit", async () => {
    const { userId } = await requireAuth();
    const id = parseRouteId((await params).id, "赛事 ID");
    const { tempName } = await readJsonObject(request, ["tempName"]);
    return submitApplication(id, userId, tempName);
  });
});

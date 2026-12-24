import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { parseRouteId } from "@/lib/request-validation";
import { resignAdministrator } from "@/features/tournaments/server/membership";

export const dynamic = "force-dynamic";

export const POST = withRequestCapacity(function handlePOST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "tournaments.resign", async () => {
    const { userId } = await requireAuth();
    const id = parseRouteId((await params).id, "赛事 ID");
    return resignAdministrator(id, userId);
  });
});

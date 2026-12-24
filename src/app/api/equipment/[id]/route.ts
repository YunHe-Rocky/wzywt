import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { equipmentDetail } from "@/features/equipment/server/list";
import { parseRouteId } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

export const GET = withRequestCapacity(function handleGET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "equipment.detail", async () => {
    return equipmentDetail(parseRouteId((await params).id, "装备 ID"));
  });
});

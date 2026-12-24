import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { heroDetail, updateHeroLanes } from "@/features/heroes/server/detail";
import { requireSuperAdmin } from "@/lib/permissions";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

export const GET = withRequestCapacity(function handleGET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "heroes.detail", async () => {
    return heroDetail(parseRouteId((await params).id, "英雄 ID"));
  });
});

export const PATCH = withRequestCapacity(function handlePATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "heroes.lanes", async () => {
    await requireSuperAdmin();
    const heroId = parseRouteId((await params).id, "英雄 ID");
    return updateHeroLanes(heroId, await readJsonObject(request, ["roleType", "secondaryRoleTypes"]));
  });
});

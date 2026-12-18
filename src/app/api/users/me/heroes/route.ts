import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { getPowers, addPower, removePower } from "@/features/profile/server/preferences";
import { parseRouteId, singleQuery, readJsonObject } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

export const GET = withRequestCapacity(function handleGET(request: Request) {
  return respondJson(request, "profile.heroes.read", async () => {
    return getPowers((await requireAuth()).userId);
  });
});

export const POST = withRequestCapacity(function handlePOST(request: Request) {
  return respondJson(request, "profile.heroes.create", async () => {
    const { userId } = await requireAuth();
    const input = await readJsonObject(request, ["roleType", "heroId", "heroName", "powerScore"]);
    return addPower(userId, input);
  });
});

export const DELETE = withRequestCapacity(function handleDELETE(request: Request) {
  return respondJson(request, "profile.heroes.remove", async () => {
    const { userId } = await requireAuth();
    const rawId = singleQuery(new URL(request.url).searchParams, "id");
    return removePower(userId, parseRouteId(rawId ?? "", "战力记录 ID"));
  });
});

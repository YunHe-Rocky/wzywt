import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { saveProfile } from "@/features/profile/server/account";
import { requireAuth } from "@/lib/auth";
import { readJsonObject } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

export const PATCH = withRequestCapacity(function handlePATCH(request: Request) {
  return respondJson(request, "profile.update", async () => {
    const { userId } = await requireAuth();
    return saveProfile(userId, await readJsonObject(request, ["gameNickname", "gameId"]));
  });
});

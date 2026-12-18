import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { getPreferences, savePreferences } from "@/features/profile/server/preferences";
import { readJsonObject } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

export const GET = withRequestCapacity(function handleGET(request: Request) {
  return respondJson(request, "profile.roles.read", async () => {
    return getPreferences((await requireAuth()).userId);
  });
});

export const PUT = withRequestCapacity(function handlePUT(request: Request) {
  return respondJson(request, "profile.roles.save", async () => {
    const { userId } = await requireAuth();
    const { preferences } = await readJsonObject(request, ["preferences"]);
    return savePreferences(userId, preferences);
  });
});

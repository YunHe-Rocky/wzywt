import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { getHeroSyncProgress } from "@/features/heroes/server/sync-jobs";
import { requireSuperAdmin } from "@/lib/permissions";

export const dynamic = "force-dynamic";

export const GET = withRequestCapacity(function handleGET(request: Request) {
  return respondJson(request, "heroes.sync.status", async () => {
    await requireSuperAdmin();
    return { progress: await getHeroSyncProgress() };
  });
});

import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { crawlSettingNames, crawlSettings, saveCrawlSettings } from "@/features/admin/server/crawl-settings";
import { requireSuperAdmin } from "@/lib/permissions";
import { readJsonObject } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

export const GET = withRequestCapacity(function handleGET(request: Request) {
  return respondJson(request, "admin.settings.read", async () => {
    await requireSuperAdmin();
    return crawlSettings();
  });
});

export const PUT = withRequestCapacity(function handlePUT(request: Request) {
  return respondJson(request, "admin.settings.update", async () => {
    await requireSuperAdmin();
    return saveCrawlSettings(await readJsonObject(request, crawlSettingNames, 16 * 1024));
  });
});

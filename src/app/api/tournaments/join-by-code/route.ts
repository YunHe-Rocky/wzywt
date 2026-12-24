import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { readJsonObject } from "@/lib/request-validation";
import { previewInvitation } from "@/features/tournaments/server/membership";

export const dynamic = "force-dynamic";

export const POST = withRequestCapacity(function handlePOST(request: Request) {
  return respondJson(request, "tournaments.preview", async () => {
    const { userId } = await requireAuth();
    const { code } = await readJsonObject(request, ["code"], 1024);
    return previewInvitation(userId, code);
  });
});

import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { MAX_AVATAR_SIZE } from "@/features/profile/server/avatar";
import { saveAvatar } from "@/features/profile/server/account";
import { requireAuth } from "@/lib/auth";
import { readFormDataRequest } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

export const POST = withRequestCapacity(function handlePOST(request: Request) {
  return respondJson(request, "profile.avatar", async () => {
    const { userId } = await requireAuth();
    return saveAvatar(userId, await readFormDataRequest(request, MAX_AVATAR_SIZE + 256 * 1024));
  });
});

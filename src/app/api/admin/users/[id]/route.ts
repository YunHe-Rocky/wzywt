import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireSuperAdmin } from "@/lib/permissions";
import { changeAccount, removeAccount } from "@/features/admin/server/directory";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

export const PATCH = withRequestCapacity(function handlePATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "admin.users.update", async () => {
    const actor = await requireSuperAdmin();
    const id = parseRouteId((await params).id, "用户 ID");
    return changeAccount(actor.userId, id, await readJsonObject(request, ["role", "banned"]));
  });
});

export const DELETE = withRequestCapacity(function handleDELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "admin.users.delete", async () => {
    const actor = await requireSuperAdmin();
    return removeAccount(actor.userId, parseRouteId((await params).id, "用户 ID"));
  });
});

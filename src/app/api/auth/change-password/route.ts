import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { changePassword } from "@/features/auth/server/credentials";
import { getSession } from "@/lib/session";
import { readJsonObject } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

export const POST = withRequestCapacity(function handlePOST(request: Request) {
  return respondJson(request, "auth.change-password", async () => {
    const session = await getSession();
    const body = await readJsonObject(request, ["answer", "verifyOnly", "newPassword", "confirmPassword"]);
    const version = await changePassword(session, body);
    if (version === null) return { ok: true, verified: true };
    session.sessionVersion = version;
    await session.save();
    return { ok: true };
  });
});

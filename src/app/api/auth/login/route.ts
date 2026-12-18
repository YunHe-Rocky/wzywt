import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { verifyLogin } from "@/features/auth/server/credentials";
import { getRequestIp } from "@/lib/auth-rate-limit";
import { getSession } from "@/lib/session";
import { readJsonObject } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

export const POST = withRequestCapacity(function handlePOST(request: Request) {
  return respondJson(request, "auth.login", async () => {
    const body = await readJsonObject(request, ["username", "password"]);
    const { id, username, role, sessionVersion } = await verifyLogin(body, getRequestIp(request.headers));
    const session = await getSession();
    Object.assign(session, { userId: id, username, role, sessionVersion });
    await session.save();
    return { id, username, role };
  });
});

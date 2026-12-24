import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { completePasswordReset, startPasswordReset } from "@/features/auth/server/reset-password";
import { getRequestIp } from "@/lib/auth-rate-limit";
import { assertFields, readJsonRequest } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

export const POST = withRequestCapacity(function handlePOST(request: Request) {
  return respondJson(request, "auth.reset-password", async () => {
    const body = await readJsonRequest(request, 4096);
    const ip = getRequestIp(request.headers);
    if (body && typeof body === "object" && "resetToken" in body) {
      assertFields(body, ["resetToken", "newPassword", "confirmPassword"]);
      return completePasswordReset(body, ip);
    }
    assertFields(body, ["username", "answer"]);
    return startPasswordReset(body, ip);
  });
});

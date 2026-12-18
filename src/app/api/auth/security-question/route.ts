import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { getSession } from "@/lib/session";
import { getRequestIp } from "@/lib/auth-rate-limit";
import { readJsonObject, singleQuery } from "@/lib/request-validation";
import { lookupQuestion, setSecurityQuestion } from "@/features/auth/server/security-question";

export const dynamic = "force-dynamic";

export const GET = withRequestCapacity(function handleGET(request: Request) {
  return respondJson(request, "security-question.lookup", async () => {
    const username = singleQuery(new URL(request.url).searchParams, "username");
    return lookupQuestion(username, getRequestIp(request.headers));
  });
});

export const POST = withRequestCapacity(function handlePOST(request: Request) {
  return respondJson(request, "security-question.update", async () => {
    const session = await getSession();
    const body = await readJsonObject(request, ["currentPassword", "securityQuestion", "customQuestion", "securityAnswer"]);
    const updated = await setSecurityQuestion(session, body);
    session.sessionVersion = updated.sessionVersion;
    await session.save();
    return { ok: true, question: updated.question };
  });
});

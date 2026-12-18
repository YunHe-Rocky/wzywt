import { withRequestCapacity } from "@/lib/request-capacity";
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { getSession } from "@/lib/session";
import { getRequestIp } from "@/lib/auth-rate-limit";
import { readJsonRequest } from "@/lib/request-validation";
import { apiErrorResponse } from "@/lib/api-errors";
import { ServiceError } from "@/lib/service-error";
import { lookupQuestion, setSecurityQuestion } from "@/features/auth/server/security-question";

export const dynamic = "force-dynamic";

export const GET = withRequestCapacity(async (request: NextRequest) => {
  try {
    const names = request.nextUrl.searchParams.getAll("username");
    return NextResponse.json(await lookupQuestion(names.length === 1 ? names[0] : null, getRequestIp(request.headers)));
  } catch (error) {
    return apiErrorResponse(error, { request, useCase: "security-question.lookup" });
  }
});

export const POST = withRequestCapacity(async (request: NextRequest) => {
  try {
    const user = await requireAuth();
    const body = await readJsonRequest(request, 4096);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ServiceError("VALIDATION_ERROR", "请求体必须是对象");
    const updated = await setSecurityQuestion(user.userId, body as Record<string, unknown>);
    const session = await getSession();
    session.sessionVersion = updated.sessionVersion;
    await session.save();
    return NextResponse.json({ ok: true, question: updated.question });
  } catch (error) {
    return apiErrorResponse(error, { request, useCase: "security-question.update" });
  }
});

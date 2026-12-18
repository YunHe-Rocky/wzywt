import { NextRequest, NextResponse } from "next/server";
import { externalRequestCost, externalRequestLane } from "@/core/resource-policy";
import { resourceGovernor } from "@/lib/resource-governor";
import { parsePublicOrigin } from "@/lib/public-origin";

function trustedWrite(req: NextRequest) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return true;
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  if (site === "cross-site" || site === "same-site") return false;
  if (origin === null) return true; // CLI and internal clients may omit Origin.
  try {
    const expected = process.env.PUBLIC_ORIGIN || (process.env.NODE_ENV !== "production" ? req.nextUrl.origin : "");
    return origin === parsePublicOrigin(expected);
  } catch {
    return false;
  }
}

export function rejectOverload(req: NextRequest, requestId: string) {
  const path = req.nextUrl.pathname;
  const cost = externalRequestCost(path, req.method, req.headers.get("content-type") || "");
  const admission = resourceGovernor.admit(cost, externalRequestLane(path, req.method));
  if (!admission.allowed) return NextResponse.json({ error: "当前访问繁忙，请稍后重试", code: "RESOURCE_BUSY", requestId }, {
    status: 503, headers: { "Retry-After": String(admission.retryAfterSeconds), "Cache-Control": "no-store", "x-request-id": requestId },
  });
}

export function rejectApiAccess(req: NextRequest, requestId: string, isPublic = false) {
  const headers = { "Cache-Control": "no-store", "x-request-id": requestId };
  if (!trustedWrite(req)) {
    return NextResponse.json({ error: "请求来源与站点不一致", code: "ORIGIN_REJECTED", requestId }, { status: 403, headers });
  }
  if (!isPublic && !req.cookies.get("wzyt_session")?.value) {
    return NextResponse.json({ error: "请先登录", code: "UNAUTHENTICATED", requestId }, { status: 401, headers });
  }
}

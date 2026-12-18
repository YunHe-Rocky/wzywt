export const dynamic = "force-dynamic";

import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { readiness } from "@/features/monitor/readiness";

function tokenMatches(request: NextRequest): boolean {
  const expected = process.env.HEALTH_DETAILS_TOKEN?.trim();
  const provided = request.headers.get("x-health-details-token")?.trim();
  if (!expected || !provided) return false;
  const expectedBytes = Buffer.from(expected);
  const providedBytes = Buffer.from(provided);
  return expectedBytes.length === providedBytes.length && timingSafeEqual(expectedBytes, providedBytes);
}

export async function GET(request: NextRequest) {
  const releaseId = process.env.APP_RELEASE_ID?.trim() || "development";
  if (request.nextUrl.searchParams.get("mode") === "live") {
    return NextResponse.json(
      { ok: true, releaseId, mode: "liveness" },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const body = await readiness(releaseId, tokenMatches(request));
  return NextResponse.json(body, {
    status: body.ok ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}

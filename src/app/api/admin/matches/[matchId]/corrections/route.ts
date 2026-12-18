import { withRequestCapacity } from "@/lib/request-capacity";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { correctMatchRecord } from "@/features/matches/server/records";
import { apiErrorResponse } from "@/lib/api-errors";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";

type Context = { params: Promise<{ matchId: string }> };

async function handlePATCH(request: NextRequest, context: Context) {
  try {
    const { matchId } = await context.params;
    return NextResponse.json(await correctMatchRecord(parseRouteId(matchId, "比赛 ID"), await readJsonObject(request, ["matchPlayerId", "field", "value", "reason", "expectedUpdatedAt", "expectedMatchRevision", "disputeId"], 8192)));
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export const PATCH = withRequestCapacity(handlePATCH);

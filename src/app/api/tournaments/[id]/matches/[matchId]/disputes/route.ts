import { withRequestCapacity } from "@/lib/request-capacity";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { createMatchDispute } from "@/features/matches/server/records";
import { apiErrorResponse } from "@/lib/api-errors";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";

type Context = { params: Promise<{ id: string; matchId: string }> };

async function handlePOST(request: NextRequest, context: Context) {
  try {
    const params = await context.params;
    return NextResponse.json(
      { dispute: await createMatchDispute(parseRouteId(params.id, "赛事 ID"), parseRouteId(params.matchId, "比赛 ID"), await readJsonObject(request, ["message", "matchPlayerId", "field"], 8192)) },
      { status: 201 },
    );
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export const POST = withRequestCapacity(handlePOST);

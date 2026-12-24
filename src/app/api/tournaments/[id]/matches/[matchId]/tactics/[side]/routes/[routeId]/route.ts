import { withRequestCapacity } from "@/lib/request-capacity";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { isMatchSide } from "@/features/matches/model";
import { deleteOwnTacticRoute } from "@/features/tactics/server/service";
import { apiErrorResponse } from "@/lib/api-errors";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";
import { ServiceError } from "@/lib/service-error";

type Context = { params: Promise<{ id: string; matchId: string; side: string; routeId: string }> };

async function handleDELETE(request: NextRequest, context: Context) {
  try {
    const params = await context.params;
    if (!isMatchSide(params.side)) throw new ServiceError("VALIDATION_ERROR", "战术阵营无效");
    const { expectedRevision } = await readJsonObject(request, ["expectedRevision"], 1024);
    return NextResponse.json(await deleteOwnTacticRoute(parseRouteId(params.id, "赛事 ID"), parseRouteId(params.matchId, "比赛 ID"), params.side, parseRouteId(params.routeId, "路线 ID"), expectedRevision));
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export const DELETE = withRequestCapacity(handleDELETE);

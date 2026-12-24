import { withRequestCapacity } from "@/lib/request-capacity";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api-errors";
import { authorizeSuperAdmin } from "@/lib/permissions";
import { AnnouncementValidationError } from "@/features/announcements/model";
import { createAnnouncement, listPublishedAnnouncements } from "@/features/announcements/server/service";
import { booleanQuery, tryReadJsonRequest } from "@/lib/request-validation";

async function handleGET(req: NextRequest) {
  try {
    const full = booleanQuery(req.nextUrl.searchParams, "full");
    return NextResponse.json({ announcements: await listPublishedAnnouncements(full) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

async function handlePOST(req: NextRequest) {
  const authorization = await authorizeSuperAdmin();
  const userId = authorization.ok ? authorization.user.userId : 0;
  if (!userId) return NextResponse.json({ error: "无权限" }, { status: 403 });

  const body = await tryReadJsonRequest(req, ["title", "version", "content"], 256 * 1024);
  if (!body.ok) return body.response;
  try {
    const created = await createAnnouncement(body.value);
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    if (error instanceof AnnouncementValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return apiErrorResponse(error);
  }
}

export const GET = withRequestCapacity(handleGET);
export const POST = withRequestCapacity(handlePOST);

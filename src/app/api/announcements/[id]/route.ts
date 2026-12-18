import { withRequestCapacity } from "@/lib/request-capacity";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api-errors";
import { authorizeSuperAdmin } from "@/lib/permissions";
import { AnnouncementValidationError } from "@/features/announcements/model";
import {
  deleteAnnouncement,
  isAnnouncementNotFound,
  updateAnnouncement,
} from "@/features/announcements/server/service";
import { tryParseRouteId, tryReadJsonRequest } from "@/lib/request-validation";

async function handlePUT(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const authorization = await authorizeSuperAdmin();
  const userId = authorization.ok ? authorization.user.userId : 0;
  if (!userId) return NextResponse.json({ error: "无权限" }, { status: 403 });
  const id = tryParseRouteId(params.id, "公告 ID");
  if (typeof id !== "number") return id;

  const body = await tryReadJsonRequest(req, ["title", "version", "content", "slug", "published"], 256 * 1024);
  if (!body.ok) return body.response;
  try {
    const updated = await updateAnnouncement(
      id,
      body.value,
    );
    return NextResponse.json(updated);
  } catch (error) {
    if (error instanceof AnnouncementValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (isAnnouncementNotFound(error)) {
      return NextResponse.json({ error: "公告不存在" }, { status: 404 });
    }
    return apiErrorResponse(error);
  }
}

async function handleDELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const authorization = await authorizeSuperAdmin();
  const userId = authorization.ok ? authorization.user.userId : 0;
  if (!userId) return NextResponse.json({ error: "无权限" }, { status: 403 });
  const id = tryParseRouteId(params.id, "公告 ID");
  if (typeof id !== "number") return id;

  try {
    await deleteAnnouncement(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof AnnouncementValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (isAnnouncementNotFound(error)) {
      return NextResponse.json({ error: "公告不存在" }, { status: 404 });
    }
    return apiErrorResponse(error);
  }
}

export const PUT = withRequestCapacity(handlePUT);
export const DELETE = withRequestCapacity(handleDELETE);

import { withRequestCapacity } from "@/lib/request-capacity";
import { apiErrorResponse } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { readCurrentAvatar } from "@/features/profile/server/avatar-reader";

export const dynamic = "force-dynamic";

async function handleGET(request: Request, props: { params: Promise<{ filename: string }> }) {
  try {
    await requireAuth();
    const { filename } = await props.params;
    const { bytes, mime } = await readCurrentAvatar(filename);
    return new Response(bytes, {
      headers: {
        "Content-Type": mime,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return apiErrorResponse(error, { request, useCase: "profile.avatar.read" });
  }
}

export const GET = withRequestCapacity(handleGET);

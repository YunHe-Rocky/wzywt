import { ROOM_CODE_PATTERN } from "@/features/tournaments/model";
import { consumeRoomCodeAttempt } from "@/lib/auth-rate-limit";
import { PermissionError } from "@/lib/permissions";
import { ServiceError } from "@/lib/service-error";
import { requireRoomAdmin, roomTransaction } from "./access";
import { addRegisteredTournamentPlayer, addTemporaryTournamentPlayer, assertCanAddPlayer } from "./capacity";
import { getJoinRoomPreview } from "./room-preview";

function roomCode(value: unknown) {
  if (typeof value !== "string" || !ROOM_CODE_PATTERN.test(value.trim())) {
    throw new ServiceError("VALIDATION_ERROR", "请输入 6 位房间号");
  }
  return value.trim();
}

export async function previewInvitation(userId: number, value: unknown) {
  const code = roomCode(value);
  await consumeRoomCodeAttempt(userId);
  const preview = await getJoinRoomPreview(userId, code);
  if (!preview) throw new ServiceError("NOT_FOUND", "赛事不存在");
  return preview;
}

export async function joinRoom(tournamentId: number, userId: number, value?: unknown) {
  const code = value === undefined ? undefined : roomCode(value);
  if (code) await consumeRoomCodeAttempt(userId);
  return { player: await addRegisteredTournamentPlayer(tournamentId, userId, code) };
}

function temporaryName(value: unknown) {
  if (value !== undefined && (typeof value !== "string" || value.trim().length > 32)) {
    throw new ServiceError("VALIDATION_ERROR", "临时选手名称不能超过32个字符");
  }
  return typeof value === "string" ? value.trim() || null : null;
}

export async function addTemporaryPlayer(tournamentId: number, userId: number, input: unknown) {
  const tempName = temporaryName(input);
  return { player: await addTemporaryTournamentPlayer({ actorId: userId, tournamentId, tempName }) };
}

export async function submitApplication(tournamentId: number, userId: number, input: unknown) {
  const tempName = temporaryName(input);
  return roomTransaction(async tx => {
    const member = await tx.tournamentPlayer.findUnique({
      where: { tournamentId_userId: { tournamentId, userId } }, select: { isTemporary: true, isSpectator: true },
    });
    if (!member || member.isTemporary || member.isSpectator) throw new PermissionError();
    await assertCanAddPlayer(tx, tournamentId);
    const application = await tx.tempPlayerApplication.create({
      data: { tournamentId, applicantId: userId, tempName, status: "pending" },
    });
    return { application };
  });
}

export async function pendingApplications(tournamentId: number, userId: number) {
  return roomTransaction(async tx => {
    await requireRoomAdmin(tx, tournamentId, userId);
    const applications = await tx.tempPlayerApplication.findMany({
      where: { tournamentId, status: "pending" },
      include: { applicant: { select: { id: true, username: true } } },
    });
    return { applications };
  });
}

export async function reviewApplication(tournamentId: number, userId: number, applicationId: number, status: unknown) {
  if (status === "approved") {
    await addTemporaryTournamentPlayer({ tournamentId, actorId: userId, applicationId });
  } else if (status === "rejected") {
    await roomTransaction(async tx => {
      await requireRoomAdmin(tx, tournamentId, userId);
      const updated = await tx.tempPlayerApplication.updateMany({
        where: { id: applicationId, tournamentId, status: "pending" }, data: { status },
      });
      if (updated.count !== 1) throw new ServiceError("NOT_FOUND", "申请不存在或已处理");
    });
  } else throw new ServiceError("VALIDATION_ERROR", "无效的审批状态");
  return { ok: true };
}

export function resignAdministrator(tournamentId: number, userId: number) {
  return roomTransaction(async tx => {
    const role = await requireRoomAdmin(tx, tournamentId, userId);
    if (role === "owner") throw new ServiceError("VALIDATION_ERROR", "房主不能退出管理，请先转交房间");
    await tx.tournamentAdmin.delete({
      where: { tournamentId_userId: { tournamentId, userId }, role: "co_owner" },
    });
    return { ok: true };
  });
}

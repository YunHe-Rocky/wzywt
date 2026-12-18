import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { PermissionError } from "@/lib/permissions";
import { parseRouteId, singleQuery } from "@/lib/request-validation";
import { ServiceError } from "@/lib/service-error";
import { deleteUserAndOwnedTournaments } from "@/features/users/server/deleteUser";

const pageSize = 20;

function pagination(params: URLSearchParams) {
  const page = parseRouteId(singleQuery(params, "page") ?? "1", "页码");
  const skip = (page - 1) * pageSize;
  if (skip > 2_147_483_647) throw new ServiceError("VALIDATION_ERROR", "页码超出范围");
  return { page, skip };
}

export async function listUsers(params: URLSearchParams) {
  const { page, skip } = pagination(params);
  const search = singleQuery(params, "search")?.trim() || "";
  if (search.length > 32) throw new ServiceError("VALIDATION_ERROR", "用户名检索词过长");
  const where: Prisma.UserWhereInput = {
    isTemporary: false, deletedAt: null,
    ...(search ? { username: { contains: search } } : {}),
  };
  const total = await prisma.user.count({ where });
  const users = skip >= total ? [] : await prisma.user.findMany({
    where, skip, take: pageSize, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, username: true, role: true, banned: true, avatar: true, createdAt: true,
      _count: { select: { tournamentPlayers: true } } },
  });
  return { users, total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
}

export async function listAdminTournaments(params: URLSearchParams) {
  const { page, skip } = pagination(params);
  const total = await prisma.tournament.count();
  const rows = skip >= total ? [] : await prisma.tournament.findMany({
    skip, take: pageSize, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, name: true, code: true, status: true, deadline: true, createdAt: true,
      _count: { select: { players: true } } },
  });
  const tournaments = rows.map(({ _count, ...room }) => ({ ...room, playerCount: _count.players }));
  return { tournaments, total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
}

async function editableAccount(actorId: number, id: number) {
  if (actorId === id) throw new ServiceError("VALIDATION_ERROR", "不能操作自己");
  const target = await prisma.user.findUnique({
    where: { id }, select: { role: true, isTemporary: true, deletedAt: true, sessionVersion: true },
  });
  if (!target || target.isTemporary || target.deletedAt) throw new ServiceError("NOT_FOUND", "用户不存在");
  if (target.role !== "user") throw new PermissionError();
  return target;
}

export async function changeAccount(actorId: number, id: number, { role, banned }: Record<string, unknown>) {
  if (banned !== undefined && typeof banned !== "boolean") throw new ServiceError("VALIDATION_ERROR", "封禁状态必须为布尔值");
  if (role !== undefined && role !== "admin" && role !== "user") throw new ServiceError("VALIDATION_ERROR", "无效的用户角色");
  if (role === undefined && banned === undefined) throw new ServiceError("VALIDATION_ERROR", "没有可更新字段");

  const { sessionVersion } = await editableAccount(actorId, id);
  try {
    const [user] = await prisma.$transaction([prisma.user.update({
      // A concurrent promotion or deactivation must invalidate the prior read.
      where: { id, sessionVersion, role: "user", isTemporary: false, deletedAt: null },
      data: { role, banned, sessionVersion: { increment: 1 } },
      select: { id: true, username: true, role: true, banned: true },
    }), prisma.passwordResetToken.deleteMany({ where: { userId: id } })]);
    return { ok: true, user };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      throw new ServiceError("CONFLICT", "账号已发生变化，请刷新后重试");
    }
    throw error;
  }
}

export async function removeAccount(actorId: number, id: number) {
  await editableAccount(actorId, id);
  await deleteUserAndOwnedTournaments(id);
  return { ok: true };
}

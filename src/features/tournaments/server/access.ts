import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { PermissionError } from "@/lib/permissions";
import { ServiceError } from "@/lib/service-error";
import { canViewTournamentMemberIdentity } from "@/features/tournaments/model";

export async function roomTransaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError)) throw error;
      if (error.code === "P2034" && attempt < 3) continue;
      if (["P2034", "P2002", "P2003", "P2025"].includes(error.code)) {
        throw new ServiceError("CONFLICT", "房间资料已变化，请刷新后重试");
      }
      throw error;
    }
  }
}

export async function requireRoomAdmin(tx: Prisma.TransactionClient, tournamentId: number, userId: number) {
  const admin = await tx.tournamentAdmin.findUnique({
    where: { tournamentId_userId: { tournamentId, userId } }, select: { role: true },
  });
  if (!admin || !canViewTournamentMemberIdentity(admin.role)) throw new PermissionError();
  return admin.role;
}

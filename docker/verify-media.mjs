import { PrismaClient } from "@prisma/client";
import { runtimeEnvironment } from "./runtime-env.mjs";
import { assertContainerStorage } from "../scripts/compose/compose-storage.mjs";
import { auditMedia } from "../scripts/maintenance/media-audit.mjs";

assertContainerStorage();
Object.assign(process.env, runtimeEnvironment(process.env));
const prisma = new PrismaClient();
try {
  let samples = 0;
  const result = await auditMedia({
    prisma, mediaRoot: process.env.MEDIA_STORAGE_DIR, avatarRoot: process.env.AVATAR_DIR,
    visit(entry) {
      if (!entry.ok && samples++ < 10) console.error("[media-manifest]", entry.kind, entry.recordId, entry.problem);
    },
  });
  if (result.failures) throw new Error("media manifest found " + result.failures + " missing or inconsistent object(s)");
  console.log("[media-manifest] verified " + result.total + " objects", result.counts);
} finally {
  await prisma.$disconnect();
}

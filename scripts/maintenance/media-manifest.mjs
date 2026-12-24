import { mkdir, open } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { auditMedia } from "./media-audit.mjs";
import { PrismaClient } from "@prisma/client";
import { resolveAvatarDirectory } from "../../src/features/profile/server/avatar-directory.mjs";
import { heroBackupRoot, heroFileManifest } from "../deployment/hero-storage.mjs";

const { loadEnvConfig } = createRequire(import.meta.url)("@next/env");
loadEnvConfig(process.cwd());

const outputArgument = process.argv[2];
if (!outputArgument) throw new Error("usage: node scripts/maintenance/media-manifest.mjs OUTPUT.json");
const outputPath = resolve(outputArgument);
const mediaRoot = resolve(process.env.MEDIA_STORAGE_DIR || join(process.cwd(), ".cache", "media"));
const avatarRoot = resolveAvatarDirectory();
const heroes = heroFileManifest(heroBackupRoot());

const prisma = new PrismaClient();
try {
  const objects = [], problems = [];
  const { counts } = await auditMedia({
    prisma, mediaRoot, avatarRoot,
    visit(entry) {
      objects.push(entry);
      if (!entry.ok) problems.push({ kind: entry.kind, recordId: entry.recordId, storageKey: entry.storageKey, problem: entry.problem });
    },
  });
  const manifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    complete: problems.length === 0,
    counts: { ...counts, heroFiles: heroes.length },
    heroFiles: heroes,
    objects,
    problems,
  };
  await mkdir(dirname(outputPath), { recursive: true });
  const handle = await open(outputPath, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(manifest, null, 2) + "\n", "utf8");
  } finally {
    await handle.close();
  }
  if (problems.length > 0) throw new Error("media manifest found " + problems.length + " missing or inconsistent object(s)");
  console.log("[media-manifest] verified " + objects.length + " objects -> " + outputPath);
} finally {
  await prisma.$disconnect();
}


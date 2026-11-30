import { readFileSync, mkdirSync, writeFileSync, readdirSync, statSync, existsSync, lstatSync, realpathSync, unlinkSync, copyFileSync, constants, openSync, readSync, closeSync } from "node:fs";
import { resolve, relative, isAbsolute, parse, dirname } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { PrismaClient, Prisma } from "@prisma/client";
import { parseSelectedEnv } from "../deployment/deploy-env.mjs";
import { resolveAvatarDirectory } from "../../src/features/profile/server/avatar-directory.mjs";
import { fixtureSource, legacyFixtureNames, exclusiveFixtureGraph } from "./cleanup-policy.mjs";

const project = resolve(import.meta.dirname, "../..");
const environmentKeys = ["DATABASE_URL", "MEDIA_STORAGE_DIR", "AVATAR_DIR", "SEED_USER_PASSWORD", "MYSQLDUMP_BIN"];
const mediaPattern = /^(?:match-screenshots|post-videos)\/\d{4}\/\d{2}\/[a-f0-9-]+\.[a-z0-9]+$/;
const avatarPattern = /^\d+_\d+\.(?:jpg|png|webp)$/;
const many = select => ({ select, orderBy: { id: "asc" } });
const uniqueIds = values => [...new Set(values.filter(value => Number.isInteger(value)))].sort((a, b) => a - b);

// targetId is polymorphic. Only these actions identify a removed user, whose
// membership may no longer exist but whose audit history must remain protected.
const userTargetActions = new Set(["kick", "demote_and_kick"]);
const operationParticipants = operation => [
  operation.adminId,
  ...(userTargetActions.has(operation.action) ? [operation.targetId] : []),
];

function options(args) {
  const result = { apply: false, envFile: null, backupDir: null };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--apply") result.apply = true;
    else if (args[i] === "--dry-run") continue;
    else if (["--env-file", "--backup-dir"].includes(args[i]) && args[i + 1] && !args[i + 1].startsWith("--")) {
      result[args[i] === "--env-file" ? "envFile" : "backupDir"] = resolve(args[++i]);
    } else throw new Error("用法：npm run db:clean:test -- [--env-file PATH] [--dry-run|--apply] [--backup-dir PATH]");
  }
  if (args.includes("--apply") && args.includes("--dry-run")) throw new Error("--apply 与 --dry-run 不能同时使用");
  return result;
}

export function cleanupEnvironment({ envFile, environment = process.env, workspace = project } = {}) {
  const file = envFile || (existsSync(resolve(workspace, ".env")) ? resolve(workspace, ".env") : null);
  const result = { ...environment };
  if (file) {
    const settings = Object.fromEntries(parseSelectedEnv(readFileSync(file, "utf8"), environmentKeys));
    // A selected file is authoritative. Never combine another database's
    // storage paths/password with the selected database, or fall back silently.
    for (const key of environmentKeys) delete result[key];
    if (!settings.DATABASE_URL?.trim()) throw new Error("所选配置文件必须明确包含 DATABASE_URL；拒绝使用进程中残留的连接");
    Object.assign(result, settings);
  }
  if (!result.DATABASE_URL?.trim()) throw new Error("未找到 DATABASE_URL；请提供实际配置文件路径 --env-file，不要在聊天中粘贴凭据");
  const target = new URL(result.DATABASE_URL);
  if (target.protocol !== "mysql:" || !target.pathname.slice(1)) throw new Error("数据库目标配置无效");
  return result;
}

export async function inspectCleanup(db, seedPassword = "12345678901") {
  const pool = await db.user.findMany({
    where: { OR: [{ username: { in: legacyFixtureNames } }, { username: { startsWith: "demo_test_" } }, { username: { startsWith: "ci_" } }] },
    select: {
      id: true, username: true, passwordHash: true, securityQuestion: true, securityAnswerHash: true,
      role: true, deletedAt: true, isTemporary: true, avatar: true,
      mediaReservations: many({ id: true, state: true, storageKey: true }),
    }, orderBy: { id: "asc" },
  });
  const users = [];
  for (const user of pool) {
    const source = await fixtureSource(user, seedPassword);
    // Leave even expired reservations to the existing recovery worker first.
    if (source) users.push({ ...user, source, hasActiveUpload: user.mediaReservations.some(item => item.state === "RESERVED") });
  }
  // Read actor IDs only, not post/comment bodies or private match payloads.
  // All rooms are inspected so references beyond current membership are visible.
  const rows = users.length ? await db.tournament.findMany({
    select: {
      id: true, name: true,
      players: many({ id: true, userId: true }),
      admins: many({ id: true, userId: true }),
      applications: many({ id: true, applicantId: true }),
      picks: many({ id: true, userId: true }),
      operations: many({ id: true, adminId: true, action: true, targetId: true }),
      matches: many({
        id: true, createdById: true, submittedById: true,
        players: many({ id: true, memberId: true, isGuest: true, identityConfirmedById: true, stats: { select: { confirmedById: true } } }),
        screenshots: many({ id: true, uploadedById: true, storageKey: true }),
        recognitions: many({ id: true, startedById: true }),
        disputes: many({ id: true, createdById: true, handledById: true }),
        operations: many({ id: true, adminId: true, action: true, targetId: true }),
        tacticRooms: many({
          id: true, layers: many({
            id: true, createdById: true,
            routes: many({ id: true, ownerMemberId: true }),
            markers: many({ id: true, ownerMemberId: true }),
          }),
        }),
      }),
    }, orderBy: { id: "asc" },
  }) : [];
  const postRows = users.length ? await db.combatPost.findMany({
    select: {
      id: true, authorId: true, moderatedById: true, tournamentId: true, videoStorageKey: true,
      match: { select: { tournamentId: true } },
      likes: many({ id: true, userId: true }),
      comments: many({ id: true, authorId: true, moderatedById: true }),
    }, orderBy: { id: "asc" },
  }) : [];
  const posts = postRows.map(post => ({
    id: post.id, authorId: post.authorId, videoStorageKey: post.videoStorageKey,
    tournamentIds: uniqueIds([post.tournamentId, post.match?.tournamentId]),
    participants: uniqueIds([post.authorId, post.moderatedById, ...post.likes.map(item => item.userId),
      ...post.comments.flatMap(item => [item.authorId, item.moderatedById])]),
  }));
  const rooms = rows.map(room => ({
    id: room.id, name: room.name,
    hasUnverifiedParticipant: room.matches.some(match => match.players.some(player => player.isGuest || player.memberId === null)),
    participants: uniqueIds([
      ...room.players.map(item => item.userId), ...room.admins.map(item => item.userId),
      ...room.applications.map(item => item.applicantId), ...room.picks.map(item => item.userId),
      ...room.operations.flatMap(operationParticipants),
      ...room.matches.flatMap(match => [
        match.createdById, match.submittedById,
        ...match.players.flatMap(item => [item.memberId, item.identityConfirmedById, item.stats?.confirmedById]),
        ...match.screenshots.map(item => item.uploadedById),
        ...match.recognitions.map(item => item.startedById),
        ...match.disputes.flatMap(item => [item.createdById, item.handledById]),
        ...match.operations.flatMap(operationParticipants),
        ...match.tacticRooms.flatMap(tactic => tactic.layers.flatMap(layer => [
          layer.createdById, ...layer.routes.map(item => item.ownerMemberId), ...layer.markers.map(item => item.ownerMemberId),
        ])),
      ]),
      ...posts.filter(post => post.tournamentIds.includes(room.id)).flatMap(post => post.participants),
    ]),
  }));
  const scope = exclusiveFixtureGraph(users, rooms, posts);
  const selectedUsers = users.filter(user => scope.userIds.includes(user.id));
  const mediaKeys = [...new Set([
    ...rows.filter(room => scope.tournamentIds.includes(room.id)).flatMap(room => room.matches.flatMap(match => match.screenshots.map(item => item.storageKey))),
    ...posts.filter(post => scope.postIds.includes(post.id)).map(post => post.videoStorageKey),
    ...selectedUsers.flatMap(user => user.mediaReservations.map(item => item.storageKey)),
  ].filter(Boolean))].sort();
  // The second scan happens inside a serializable transaction before any write.
  // Include all actor links and file references, including avatar changes.
  const fingerprint = createHash("sha256").update(JSON.stringify({ users, rows, postRows, scope })).digest("hex");
  return {
    ...scope, fingerprint,
    users: selectedUsers.map(user => ({ id: user.id, username: user.username, source: user.source, avatar: user.avatar })),
    tournaments: rooms.filter(room => scope.tournamentIds.includes(room.id)),
    mediaKeys,
  };
}

function backupDatabase(directory, environment, workspace) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const before = new Set(readdirSync(directory));
  const child = spawnSync(process.execPath, [resolve(project, "scripts/maintenance/db-backup.mjs"), directory], {
    cwd: workspace, env: environment, windowsHide: true, encoding: "utf8", timeout: 300_000,
  });
  if (child.status !== 0) throw new Error("数据库备份未成功，未执行删除；请检查 MYSQLDUMP_BIN 与备份目录");
  const files = readdirSync(directory).filter(name => !before.has(name) && name.endsWith(".sql") && statSync(resolve(directory, name)).size > 0);
  if (files.length !== 1) throw new Error("没有可验证的本次 SQL 备份，未执行删除");
  return resolve(directory, files[0]);
}

function ownedFile(directory, key, pattern) {
  if (!pattern.test(key)) return { status: "invalid" };
  const parent = resolve(directory), file = resolve(parent, key);
  const child = relative(parent, file);
  if (parent === parse(parent).root || !child || child.startsWith("..") || isAbsolute(child)) throw new Error("业务文件清理路径无效");
  if (!existsSync(file)) return { status: "missing" };
  const resolvedChild = relative(realpathSync(parent), realpathSync(file));
  if (lstatSync(file).isSymbolicLink() || !resolvedChild || resolvedChild.startsWith("..") || isAbsolute(resolvedChild)) throw new Error("拒绝清理链接指向的业务文件");
  if (!statSync(file).isFile()) throw new Error("业务文件清理目标不是普通文件");
  return { status: "present", file };
}

export function cleanupFileTargets(plan, environment, workspace = project) {
  const mediaRoot = resolve(workspace, environment.MEDIA_STORAGE_DIR?.trim() || ".cache/media");
  const avatarRoot = resolveAvatarDirectory(environment, workspace);
  return [
    ...plan.mediaKeys.map(key => ({ kind: "media", key, directory: mediaRoot, pattern: mediaPattern })),
    ...[...new Set(plan.users.map(user => user.avatar).filter(Boolean))].map(key => ({ kind: "avatar", key, directory: avatarRoot, pattern: avatarPattern })),
  ];
}

// Videos can exceed the maintenance container's memory budget. Hash in fixed
// blocks so verification does not allocate a buffer the size of the upload.
function fileChecksum(file) {
  const fd = openSync(file, "r"), hash = createHash("sha256"), buffer = Buffer.alloc(1024 * 1024);
  try {
    for (;;) {
      const count = readSync(fd, buffer, 0, buffer.length, null);
      if (!count) break;
      hash.update(buffer.subarray(0, count));
    }
  } finally { closeSync(fd); }
  return hash.digest("hex");
}

function backupFiles(targets, directory) {
  return targets.map(target => {
    const found = ownedFile(target.directory, target.key, target.pattern);
    if (found.status === "invalid") throw new Error("发现无效业务文件引用，未执行删除");
    if (found.status === "missing") return { ...target, backupStatus: "missing" };
    const destination = resolve(directory, "files", target.kind, target.key);
    mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
    copyFileSync(found.file, destination, constants.COPYFILE_EXCL);
    const sha256 = fileChecksum(found.file);
    if (sha256 !== fileChecksum(destination)) throw new Error("业务文件备份校验失败，未执行删除");
    return { ...target, backupStatus: "saved", sha256 };
  });
}

async function removeBackedUpFiles(db, targets) {
  const outcomes = [];
  for (const target of targets) {
    try {
      const references = target.kind === "avatar" ? await db.user.count({ where: { avatar: target.key } })
        : await db.matchScreenshot.count({ where: { storageKey: target.key } })
          + await db.combatPost.count({ where: { videoStorageKey: target.key } })
          + await db.mediaUploadReservation.count({ where: { storageKey: target.key } });
      if (references) { outcomes.push({ kind: target.kind, key: target.key, status: "referenced" }); continue; }
      const found = ownedFile(target.directory, target.key, target.pattern);
      if (found.status !== "present") { outcomes.push({ kind: target.kind, key: target.key, status: found.status }); continue; }
      // A file added/replaced since backup must not be removed without its backup.
      if (target.backupStatus !== "saved" || fileChecksum(found.file) !== target.sha256) {
        outcomes.push({ kind: target.kind, key: target.key, status: "changed" }); continue;
      }
      unlinkSync(found.file);
      outcomes.push({ kind: target.kind, key: target.key, status: "deleted" });
    } catch { outcomes.push({ kind: target.kind, key: target.key, status: "failed" }); }
  }
  return outcomes;
}

export async function runCleanup(args = process.argv.slice(2), dependencies = {}) {
  if (args.includes("--help") || args.includes("-h")) {
    const help = [
      "测试数据清理（默认只预览，不删除）",
      "预览：npm run db:clean:test -- --env-file /实际项目/.env --dry-run",
      "执行：npm run db:clean:test -- --env-file /实际项目/.env --apply",
      "备份目录：--backup-dir /独立且可写的备份目录；默认 data/cleanup-backups/时间批次",
      "前提：Node.js 24+、已安装项目依赖并生成 Prisma Client；执行删除还需 mysqldump 或 MYSQLDUMP_BIN。",
      "配置文件必须包含实际 DATABASE_URL；媒体和头像目录应与应用相同。",
      "仅删除创建来源已确认且未关联真实用户的测试记录。先备份数据库及文件，再事务复核并删除。",
      "配置不足、备份失败或候选发生变化时停止；备份及逐文件结果保存在批次目录。",
      "完整说明：docs/运维/测试数据清理.md",
    ].join("\n");
    (dependencies.log || console.log)(help);
    return { mode: "帮助" };
  }
  const workspace = dependencies.workspace || project;
  const opt = options(args);
  const environment = cleanupEnvironment({ envFile: opt.envFile, environment: dependencies.environment || process.env, workspace });
  const target = new URL(environment.DATABASE_URL);
  const log = dependencies.log || (value => console.log(JSON.stringify(value, null, 2)));
  const db = (dependencies.createClient || (url => new PrismaClient({ datasources: { db: { url } } })))(environment.DATABASE_URL);
  try {
    const plan = await inspectCleanup(db, environment.SEED_USER_PASSWORD || "12345678901");
    const report = { target: { host: target.hostname, port: target.port || "3306", database: decodeURIComponent(target.pathname.slice(1)) }, ...plan, mode: opt.apply ? "执行" : "预览" };
    log(report);
    if (!opt.apply || (!plan.userIds.length && !plan.tournamentIds.length && !plan.postIds.length)) return report;
    const directory = opt.backupDir || resolve(workspace, "data/cleanup-backups", new Date().toISOString().replaceAll(/[:.]/g, "-"));
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const sql = await (dependencies.backupDatabase || backupDatabase)(directory, environment, workspace);
    writeFileSync(resolve(directory, "cleanup-plan.json"), JSON.stringify(report, null, 2), { mode: 0o600, flag: "wx" });
    const fileBackups = backupFiles(cleanupFileTargets(plan, environment, workspace), directory);
    writeFileSync(resolve(directory, "cleanup-files.json"), JSON.stringify(fileBackups.map(({ pattern: _pattern, ...item }) => item), null, 2), { mode: 0o600, flag: "wx" });
    await db.$transaction(async tx => {
      const latest = await inspectCleanup(tx, environment.SEED_USER_PASSWORD || "12345678901");
      if (latest.fingerprint !== plan.fingerprint) throw new Error("候选数据已变化，未执行删除，请重新预览");
      const users = { in: plan.userIds }, tournaments = { in: plan.tournamentIds };
      await tx.combatPost.deleteMany({ where: { id: { in: plan.postIds } } });
      await tx.adminOperation.deleteMany({ where: { tournamentId: tournaments } });
      await tx.internalMatch.deleteMany({ where: { tournamentId: tournaments } });
      await tx.tournament.deleteMany({ where: { id: tournaments } });
      await tx.passwordResetToken.deleteMany({ where: { userId: users } });
      await tx.tournamentPick.deleteMany({ where: { userId: users } });
      await tx.user.deleteMany({ where: { id: users } });
      for (const user of plan.users) await tx.authRateLimit.deleteMany({ where: {
        scope: "login_account", keyHash: createHash("sha256").update("login_account:" + user.username).digest("hex"),
      } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
    const files = await removeBackedUpFiles(db, fileBackups);
    const result = {
      usersDeleted: plan.userIds.length, tournamentsDeleted: plan.tournamentIds.length, postsDeleted: plan.postIds.length,
      backup: sql, files, filesNeedingReview: files.filter(item => ["invalid", "changed", "failed"].includes(item.status)),
    };
    writeFileSync(resolve(directory, "cleanup-result.json"), JSON.stringify(result, null, 2), { mode: 0o600, flag: "wx" });
    log(result);
    return result;
  } finally { await db.$disconnect(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) runCleanup().catch(error => {
  const message = error?.code ? "数据库操作失败：" + error.code + "；事务未完成时会回滚，请核对目标及关联记录"
    : String(error.message).replace(/mysql:\/\/[^\s"']+/g, "[数据库连接已隐藏]");
  console.error("[test-data] " + message); process.exitCode = 1;
});

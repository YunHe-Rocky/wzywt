import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { Prisma } from "@prisma/client";
import { cleanupEnvironment, inspectCleanup, cleanupFileTargets, runCleanup } from "../../scripts/database/clean-test-data.mjs";
import { resolveAvatarDirectory } from "../../src/features/profile/server/avatar-directory.mjs";

const url = "mysql://fixture:fixture@127.0.0.1:1/selected_test";
const models = new Map(Prisma.dmmf.datamodel.models.map(model => [model.name, model]));
const fixtureUser = id => ({
  id, username: "ci_012345abcdef_" + id, passwordHash: "integration-test", securityQuestion: null,
  securityAnswerHash: null, role: "user", deletedAt: null, isTemporary: false, avatar: null, mediaReservations: [],
});
const room = (id = 10, userId = 1) => ({
  id, name: "周五内战测试", players: [{ id: 100 + id, userId }], admins: [{ id: 200 + id, userId }],
  applications: [], picks: [], operations: [], matches: [],
});
const match = () => ({
  id: 30, createdById: 1, submittedById: null,
  players: [{ id: 40, memberId: 1, isGuest: false, identityConfirmedById: null, stats: null }],
  screenshots: [], recognitions: [], disputes: [], operations: [], tacticRooms: [],
});
const post = () => ({
  id: 20, authorId: 1, moderatedById: null, tournamentId: 10, match: null,
  videoStorageKey: "post-videos/2026/11/abc.mp4", likes: [], comments: [],
});
function workspace() {
  const directory = mkdtempSync(join(tmpdir(), "wzywt-cleanup-regression-"));
  const file = (name, content) => {
    const path = resolve(directory, name); mkdirSync(resolve(path, ".."), { recursive: true }); writeFileSync(path, content); return path;
  };
  return { directory, file, close: () => rmSync(directory, { recursive: true, force: true }) };
}

// Apply Prisma's actual select contract: a missing include/select must hide that
// relation, and unknown model fields fail. This catches incomplete query graphs.
function project(modelName, value, select) {
  if (value === null) return null;
  const model = models.get(modelName);
  return Object.fromEntries(Object.entries(select).map(([key, selection]) => {
    const field = model.fields.find(item => item.name === key);
    assert.ok(field, modelName + "." + key + " must be a real Prisma field");
    if (field.kind === "object") {
      assert.ok(selection.select, "relation must select its required actor metadata");
      const relation = value[key] ?? (field.isList ? [] : null);
      return [key, field.isList ? relation.map(item => project(field.type, item, selection.select))
        : project(field.type, relation, selection.select)];
    }
    return [key, value[key] ?? null];
  }));
}

function database(initial = {}) {
  const state = { users: [fixtureUser(1)], rooms: [room()], posts: [], ...structuredClone(initial) };
  const events = [];
  const query = (name, key) => ({
    findMany: async args => {
      events.push({ type: "read", model: name });
      return state[key].map(row => project(name, row, args.select));
    },
    count: async ({ where }) => {
      if (name === "User") return state.users.filter(user => user.avatar === where.avatar).length;
      if (name === "CombatPost") return state.posts.filter(item => item.videoStorageKey === where.videoStorageKey).length;
      return 0;
    },
    deleteMany: async args => {
      const ids = args.where.id?.in;
      assert.ok(Array.isArray(ids), "delete must have explicit selected IDs");
      events.push({ type: "delete", model: name, ids: [...ids] });
      state[key] = state[key].filter(row => !ids.includes(row.id));
      return { count: ids.length };
    },
  });
  const db = {
    user: query("User", "users"), tournament: query("Tournament", "rooms"), combatPost: query("CombatPost", "posts"),
    matchScreenshot: { count: async () => 0 }, mediaUploadReservation: { count: async () => 0 },
    $disconnect: async () => events.push({ type: "disconnect" }),
    $transaction: async (callback, options) => {
      assert.equal(options.isolationLevel, "Serializable");
      await db.beforeTransaction?.();
      events.push({ type: "transaction" });
      const snapshot = structuredClone(state), before = events.length;
      try { return await callback(db); } catch (error) {
        Object.assign(state, snapshot);
        events.splice(before);
        events.push({ type: "rollback" });
        throw error;
      }
    },
  };
  for (const name of ["adminOperation", "internalMatch", "passwordResetToken", "tournamentPick", "authRateLimit"]) {
    db[name] = { deleteMany: async args => {
      assert.ok(args.where && Object.keys(args.where).length, "unscoped deletion prohibited");
      events.push({ type: "delete", model: name, where: args.where });
      if (db.failDelete === name) throw new Error("fixture transaction failure");
      return { count: 0 };
    } };
  }
  return { db, state, events };
}

function dependencies(f, fake, overrides = {}) {
  return {
    workspace: f.directory, environment: { DATABASE_URL: url }, log: () => {},
    createClient: selected => { assert.equal(selected, url); return fake.db; },
    backupDatabase: async (directory, environment) => {
      assert.equal(environment.DATABASE_URL, url);
      assert.equal(fake.events.some(event => event.type === "delete"), false);
      fake.events.push({ type: "backup" });
      const path = join(directory, "fixture.sql"); writeFileSync(path, "-- isolated fake database backup"); return path;
    },
    ...overrides,
  };
}

test("selected configuration overrides stale database and clears stale storage settings", () => {
  const f = workspace();
  try {
    const path = f.file("selected.env", "DATABASE_URL=" + url + "\nMEDIA_STORAGE_DIR=selected-media\n");
    const environment = cleanupEnvironment({ envFile: path, environment: {
      DATABASE_URL: "mysql://stale:stale@127.0.0.1/wrong_database", AVATAR_DIR: "wrong-avatars",
      SEED_USER_PASSWORD: "wrong-password", MEDIA_STORAGE_DIR: "wrong-media", PATH: "preserved",
    }, workspace: f.directory });
    assert.equal(environment.DATABASE_URL, url);
    assert.equal(environment.MEDIA_STORAGE_DIR, "selected-media");
    assert.equal(environment.AVATAR_DIR, undefined);
    assert.equal(environment.SEED_USER_PASSWORD, undefined);
    assert.equal(environment.PATH, "preserved");
    const missing = f.file("missing.env", "MEDIA_STORAGE_DIR=media\n");
    assert.throws(() => cleanupEnvironment({ envFile: missing, environment: { DATABASE_URL: url } }), /必须明确包含 DATABASE_URL/);
  } finally { f.close(); }
});

test("CLI rejects a selected file without a target even with a stale shell URL", () => {
  const f = workspace();
  try {
    const path = f.file("missing.env", "AVATAR_DIR=avatars\n");
    const result = spawnSync(process.execPath, ["scripts/database/clean-test-data.mjs", "--env-file", path, "--dry-run"], {
      cwd: resolve(import.meta.dirname, "../.."), env: { ...process.env, DATABASE_URL: url }, encoding: "utf8", windowsHide: true,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /所选配置文件必须明确包含 DATABASE_URL/);
    assert.equal(result.stderr.includes(url), false);
  } finally { f.close(); }
});

test("CLI argument flow selects the file target and dry-run never backs up or writes", async () => {
  const f = workspace(), fake = database(), output = [];
  try {
    const path = f.file("selected.env", "DATABASE_URL=" + url + "\n");
    const report = await runCleanup(["--env-file", path, "--dry-run"], dependencies(f, fake, {
      environment: { DATABASE_URL: "mysql://stale:stale@127.0.0.1/wrong_database" }, log: value => output.push(value),
    }));
    assert.deepEqual(report.userIds, [1]);
    assert.equal(report.target.database, "selected_test");
    assert.equal(fake.events.some(event => ["backup", "delete", "transaction"].includes(event.type)), false);
    assert.equal(JSON.stringify(output).includes("passwordHash"), false);
    assert.equal(JSON.stringify(output).includes("fixture:fixture"), false);
  } finally { f.close(); }
});

const ordinaryActorCases = {
  "pending application": r => r.applications.push({ id: 1, applicantId: 99 }),
  "historical pick": r => r.picks.push({ id: 1, userId: 99 }),
  "statistics confirmer": r => { r.matches[0].players[0].stats = { confirmedById: 99 }; },
  "screenshot uploader": r => r.matches[0].screenshots.push({ id: 1, uploadedById: 99, storageKey: "match-screenshots/2026/11/abc.png" }),
  "recognition initiator": r => r.matches[0].recognitions.push({ id: 1, startedById: 99 }),
  "dispute handler": r => r.matches[0].disputes.push({ id: 1, createdById: 1, handledById: 99 }),
  "match audit operator": r => r.matches[0].operations.push({ id: 1, adminId: 99 }),
  "tactic layer author": r => r.matches[0].tacticRooms.push({ id: 1, layers: [{ id: 1, createdById: 99, routes: [], markers: [] }] }),
  "tactic route owner": r => r.matches[0].tacticRooms.push({ id: 1, layers: [{ id: 1, createdById: 1, routes: [{ id: 1, ownerMemberId: 99 }], markers: [] }] }),
  "tactic marker owner": r => r.matches[0].tacticRooms.push({ id: 1, layers: [{ id: 1, createdById: 1, routes: [], markers: [{ id: 1, ownerMemberId: 99 }] }] }),
  "unidentified guest": r => { r.matches[0].players.push({ id: 2, memberId: null, isGuest: true, identityConfirmedById: 1, stats: null }); },
};
for (const [name, mutate] of Object.entries(ordinaryActorCases)) {
  test("query graph protects a fixture room containing an ordinary " + name, async () => {
    const r = room(); r.matches = [match()]; mutate(r);
    const plan = await inspectCleanup(database({ rooms: [r] }).db);
    assert.deepEqual(plan.userIds, []);
    assert.deepEqual(plan.tournamentIds, []);
    assert.deepEqual(plan.protectedUserIds, [1]);
  });
}
for (const interaction of ["comment", "like", "comment moderation"]) {
  test("ordinary " + interaction + " protects standalone and linked fixture posts", async () => {
    for (const linked of [false, true]) {
      const p = post();
      if (!linked) p.tournamentId = null;
      if (interaction === "like") p.likes.push({ id: 1, userId: 99 });
      else p.comments.push({ id: 1, authorId: interaction === "comment" ? 99 : 1, moderatedById: interaction === "comment moderation" ? 99 : null });
      const plan = await inspectCleanup(database({ rooms: linked ? [room()] : [], posts: [p] }).db);
      assert.deepEqual(plan.userIds, []);
      assert.deepEqual(plan.postIds, []);
      assert.deepEqual(plan.tournamentIds, []);
    }
  });
}

for (const action of ["kick", "demote_and_kick"]) {
  test(action + " preserves a real former participant recorded only in the audit log", async () => {
    for (const scope of ["room", "match"]) {
      const f = workspace(), r = room();
      r.matches = [match()];
      const audit = { id: 70, adminId: 1, action, targetId: 99 };
      (scope === "room" ? r.operations : r.matches[0].operations).push(audit);
      assert.equal(r.players.some(player => player.userId === 99), false);
      assert.equal(r.admins.some(admin => admin.userId === 99), false);
      const fake = database({ rooms: [r] });
      try {
        const result = await runCleanup(["--apply"], dependencies(f, fake));
        assert.deepEqual(result.userIds, []);
        assert.deepEqual(result.tournamentIds, []);
        assert.deepEqual(result.protectedUserIds, [1]);
        assert.equal(fake.events.some(event => ["backup", "transaction", "delete"].includes(event.type)), false);
        const retainedAudit = scope === "room" ? fake.state.rooms[0].operations : fake.state.rooms[0].matches[0].operations;
        assert.deepEqual(retainedAudit, [audit]);
      } finally { f.close(); }
    }
  });
}

test("audit target IDs for other actions are not interpreted as user identities", async () => {
  const r = room();
  r.operations.push({ id: 70, adminId: 1, action: "split", targetId: 99 });
  const plan = await inspectCleanup(database({ rooms: [r] }).db);
  assert.deepEqual(plan.userIds, [1]);
  assert.deepEqual(plan.tournamentIds, [10]);
});

test("references outside membership and protected fixture chains are preserved", async () => {
  const realRoom = room(11, 99); realRoom.name = "正式房间";
  realRoom.applications.push({ id: 1, applicantId: 1 });
  const shared = room(10, 1); shared.players.push({ id: 2, userId: 2 });
  const plan = await inspectCleanup(database({ users: [fixtureUser(1), fixtureUser(2)], rooms: [shared, realRoom] }).db);
  assert.deepEqual(plan.userIds, []);
  assert.deepEqual(plan.tournamentIds, []);
  assert.deepEqual(plan.protectedUserIds, [1, 2]);
});

test("active uploads protect their account and linked room", async () => {
  const user = fixtureUser(1); user.mediaReservations.push({ id: "reservation", state: "RESERVED", storageKey: null });
  const plan = await inspectCleanup(database({ users: [user] }).db);
  assert.deepEqual(plan.userIds, []);
  assert.deepEqual(plan.tournamentIds, []);
});

test("avatar targets use the same explicit, media-root and default paths as the application", () => {
  const plan = { users: [{ avatar: "1_2.png" }], mediaKeys: [] }, f = workspace();
  try {
    for (const environment of [{}, { MEDIA_STORAGE_DIR: "media" }, { MEDIA_STORAGE_DIR: "media", AVATAR_DIR: "avatars" }]) {
      const [target] = cleanupFileTargets(plan, environment, f.directory);
      assert.equal(target.directory, resolveAvatarDirectory(environment, f.directory));
    }
    assert.equal(cleanupFileTargets(plan, { MEDIA_STORAGE_DIR: "media" }, f.directory)[0].directory, resolve(f.directory, "media/avatars"));
  } finally { f.close(); }
});

test("apply backs up and deletes only proven fixtures, including media-root avatars", async () => {
  const f = workspace(), user = fixtureUser(1); user.avatar = "1_2.png";
  const fake = database({ users: [user, { ...fixtureUser(99), username: "ordinary", passwordHash: "not-a-fixture" }], posts: [post()] });
  try {
    const avatar = f.file("media/avatars/1_2.png", "avatar bytes");
    const video = f.file("media/post-videos/2026/11/abc.mp4", "video bytes");
    const report = await runCleanup(["--apply", "--backup-dir", resolve(f.directory, "backup")], dependencies(f, fake, { environment: { DATABASE_URL: url, MEDIA_STORAGE_DIR: "media" } }));
    assert.equal(report.usersDeleted, 1); assert.equal(report.tournamentsDeleted, 1); assert.equal(report.postsDeleted, 1);
    assert.deepEqual(fake.state.users.map(item => item.id), [99]);
    assert.deepEqual(report.files.map(item => item.status), ["deleted", "deleted"]);
    assert.equal(existsSync(avatar), false); assert.equal(existsSync(video), false);
    assert.equal(readFileSync(resolve(f.directory, "backup/files/avatar/1_2.png"), "utf8"), "avatar bytes");
    assert.equal(readFileSync(resolve(f.directory, "backup/files/media/post-videos/2026/11/abc.mp4"), "utf8"), "video bytes");
    assert.ok(fake.events.findIndex(event => event.type === "backup") < fake.events.findIndex(event => event.type === "delete"));
  } finally { f.close(); }
});

test("a new ordinary interaction between preview and transaction prevents every deletion", async () => {
  const f = workspace(), fake = database({ posts: [post()] });
  try {
    fake.db.beforeTransaction = () => fake.state.posts[0].comments.push({ id: 1, authorId: 99, moderatedById: null });
    await assert.rejects(() => runCleanup(["--apply"], dependencies(f, fake)), /候选数据已变化/);
    assert.deepEqual(fake.state.users.map(user => user.id), [1]);
    assert.equal(fake.events.some(event => event.type === "delete"), false);
    assert.ok(fake.events.some(event => event.type === "rollback"));
  } finally { f.close(); }
});

test("backup failure and transaction rollback keep source media intact", async () => {
  for (const failure of ["backup", "transaction"]) {
    const f = workspace(), fake = database({ posts: [post()] });
    try {
      const media = f.file(".cache/media/post-videos/2026/11/abc.mp4", "keep");
      if (failure === "transaction") fake.db.failDelete = "internalMatch";
      const deps = dependencies(f, fake, failure === "backup" ? { backupDatabase: async () => { throw new Error("backup failed"); } } : {});
      await assert.rejects(() => runCleanup(["--apply"], deps), failure === "backup" ? /backup failed/ : /fixture transaction failure/);
      assert.equal(readFileSync(media, "utf8"), "keep");
      assert.deepEqual(fake.state.users.map(user => user.id), [1]);
      assert.deepEqual(fake.state.posts.map(item => item.id), [20]);
    } finally { f.close(); }
  }
});

test("missing files are reported, and files replaced after backup are retained", async () => {
  const f = workspace(), user = fixtureUser(1); user.avatar = "1_2.png";
  const fake = database({ users: [user], posts: [post()] });
  try {
    const media = f.file(".cache/media/post-videos/2026/11/abc.mp4", "original");
    fake.db.beforeTransaction = () => writeFileSync(media, "changed by another process");
    const result = await runCleanup(["--apply"], dependencies(f, fake));
    assert.equal(result.files.find(item => item.kind === "avatar").status, "missing");
    assert.equal(result.files.find(item => item.kind === "media").status, "changed");
    assert.equal(readFileSync(media, "utf8"), "changed by another process");
    assert.equal(result.filesNeedingReview.length, 1);
  } finally { f.close(); }
});


test("help explains the runnable commands without configuration or a database", async () => {
  const lines = [];
  const result = await runCleanup(["--help"], {
    environment: {}, log: value => lines.push(value),
    createClient: () => { throw new Error("help must not connect to a database"); },
  });
  assert.equal(result.mode, "帮助");
  assert.match(lines.join("\n"), /--dry-run/);
  assert.match(lines.join("\n"), /--apply/);
  assert.match(lines.join("\n"), /MYSQLDUMP_BIN/);
});


test("media backup verifies all blocks and the final partial block before deletion", async () => {
  const f = workspace(), fake = database({ posts: [post()] });
  try {
    const content = Buffer.alloc(2 * 1024 * 1024 + 17, 99);
    content[0] = 0; content[1024 * 1024 - 1] = 1; content[1024 * 1024] = 2; content[content.length - 1] = 3;
    const key = "post-videos/2026/11/abc.mp4";
    const source = f.file(".cache/media/" + key, content);
    const backup = resolve(f.directory, "backup");
    const result = await runCleanup(["--apply", "--backup-dir", backup], dependencies(f, fake));
    const manifest = JSON.parse(readFileSync(resolve(backup, "cleanup-files.json"), "utf8"));
    assert.equal(manifest[0].sha256, createHash("sha256").update(content).digest("hex"));
    assert.deepEqual(readFileSync(resolve(backup, "files/media/" + key)), content);
    assert.equal(result.files[0].status, "deleted");
    assert.equal(existsSync(source), false);
  } finally { f.close(); }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import bcrypt from "bcryptjs";
import authModel from "../../src/features/auth/model.ts";

// Run the actual route handlers; replace only external storage, session and HTTP adapters.
function route(name, { concurrentChange = false, blocked = false } = {}) {
  const updates = [];
  const revoked = [];
  const session = { userId: 7, sessionVersion: 1, saved: 0, async save() { this.saved++; } };
  class AuthError extends Error {}
  class RateLimitError extends Error { retryAfterSeconds = 900; }
  const prisma = {
    user: {
      async findUnique() {
        return { id: 7, sessionVersion: 1, passwordHash: await bcrypt.hash("fixture-password", 4), securityAnswerHash: await bcrypt.hash("北京", 4) };
      },
      async updateMany(query) {
        if (concurrentChange || query.where.sessionVersion !== 1 || query.where.id !== 7) return { count: 0 };
        updates.push(query);
        return { count: 1 };
      },
    },
    passwordResetToken: { async deleteMany({ where }) { revoked.push(where.userId); } },
    $transaction: fn => fn(prisma),
  };
  const dependencies = {
    "@/lib/auth-rate-limit": {
      RateLimitError, getRequestIp: () => "127.0.0.1", consumeQuestionLimit: async () => {},
      async consumeAccountProofLimit() { if (blocked) throw new RateLimitError(); },
      clearAccountProofLimit: async () => {},
    },
    "@/lib/request-capacity": { withRequestCapacity: handler => handler },
    "@/lib/request-context": { requestContext: { getStore: () => undefined } },
    "@/lib/runtime-log": { runtimeLog() {} },
    "@/lib/permissions": { PermissionError: class extends Error {} },
    "node:crypto": { randomUUID: () => "test-request" },
    "next/server": { NextResponse: Response },
    "@/lib/db": { prisma },
    "@/lib/auth": {
      AuthError,
      hashPassword: value => bcrypt.hash(value, 4),
      verifyPassword: (value, hash) => bcrypt.compare(value, hash),
    },
    "@/lib/session": { async getSession() { return session; } },
    "@/features/auth/model": authModel,
  };
  function load(file) {
    const compiled = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const exports = {};
    runInNewContext(compiled, { exports, Request, Response, TransformStream, Headers, require(id) {
      assert.ok(id in dependencies, "unmocked dependency " + id);
      return dependencies[id];
    } }, { filename: file.pathname });
    return exports;
  }
  for (const path of ["lib/service-error", "lib/api-errors", "lib/request-validation", "features/auth/server/credentials", "features/auth/server/security-question"]) {
    dependencies["@/" + path] = load(new URL("../../src/" + path + ".ts", import.meta.url));
  }
  const exports = load(new URL("../../src/app/api/auth/" + name + "/route.ts", import.meta.url));
  return { updates, revoked, session, post: body => exports.POST(new Request("http://localhost/api/auth/" + name, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  })) };
}
test("changing a password rejects UTF-8 overflow before saving or advancing the session", async () => {
  for (const password of ["中".repeat(25), "x".repeat(73), "😀".repeat(19)]) {
    const r = route("change-password");
    const response = await r.post({ answer: "北京", newPassword: password, confirmPassword: password });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /72/);
    assert.equal(r.updates.length, 0);
    assert.equal(r.session.saved, 0);
  }
});
test("a 72-byte Unicode password remains accepted by both save and login rules", async () => {
  const password = "中".repeat(24);
  const r = route("change-password");
  assert.equal((await r.post({ answer: " 北京 ", newPassword: password, confirmPassword: password })).status, 200);
  assert.equal(r.updates.length, 1);
  assert.deepEqual(r.revoked, [7]);
  assert.equal(authModel.passwordValidationError(password, 1), null);
  assert.equal(await bcrypt.compare(password, r.updates[0].data.passwordHash), true);
  assert.equal(r.session.sessionVersion, 2);
  assert.equal(r.session.saved, 1);
});
test("answer verification neither changes credentials nor updates the session", async () => {
  const r = route("change-password");
  assert.equal((await r.post({ answer: "北京", verifyOnly: true })).status, 200);
  assert.equal(r.updates.length, 0);
  assert.equal(r.session.saved, 0);
});
test("security answer setup rejects whitespace and overflow that password recovery cannot accept", async () => {
  for (const answer of ["   ", "中".repeat(25), "😀".repeat(19)]) {
    const r = route("security-question");
    const response = await r.post({ currentPassword: "fixture-password", securityQuestion: "你的出生城市是？", securityAnswer: answer });
    assert.equal(response.status, 400);
    assert.equal(r.updates.length, 0);
    assert.equal(r.session.saved, 0);
  }
});
test("security answer setup normalizes a recoverable answer and rejects an oversized question", async () => {
  const answer = "中".repeat(24);
  const r = route("security-question");
  assert.equal((await r.post({ currentPassword: "fixture-password", securityQuestion: "你的出生城市是？", securityAnswer: " " + answer + " " })).status, 200);
  assert.equal(await bcrypt.compare(authModel.normalizeSecurityAnswer(answer), r.updates[0].data.securityAnswerHash), true);
  const bad = route("security-question");
  assert.equal((await bad.post({ currentPassword: "fixture-password", securityQuestion: "__custom__", customQuestion: "问".repeat(256), securityAnswer: "北京" })).status, 400);
  assert.equal(bad.updates.length, 0);
});

test("changing a security question requires the current password and revokes outstanding reset tokens", async () => {
  const body = { securityQuestion: "你的出生城市是？", securityAnswer: "上海" };
  const r = route("security-question");
  assert.equal((await r.post(body)).status, 400);
  assert.equal((await r.post({ ...body, currentPassword: "incorrect" })).status, 403);
  assert.deepEqual(r.updates, []);
  assert.equal((await r.post({ ...body, currentPassword: "fixture-password" })).status, 200);
  assert.deepEqual(r.revoked, [7]);
  assert.equal(r.session.sessionVersion, 2);
  assert.equal(r.session.saved, 1);
});

test("stale, rate-limited and ambiguous proofs cannot mutate a credential or cookie", async () => {
  const body = { answer: "北京", newPassword: "fixture-password", confirmPassword: "fixture-password" };
  for (const [options, extra, status] of [
    [{ concurrentChange: true }, {}, 401], [{ blocked: true }, {}, 429],
    [{}, { verifyOnly: "true" }, 400], [{}, { verifyOnly: true }, 400], [{}, { role: "admin" }, 400],
  ]) {
    const r = route("change-password", options);
    const response = await r.post({ ...body, ...extra });
    assert.equal(response.status, status);
    if (options.blocked) assert.equal(response.headers.get("Retry-After"), "900");
    assert.deepEqual(r.updates, []);
    assert.deepEqual(r.revoked, []);
    assert.equal(r.session.saved, 0);
  }
});

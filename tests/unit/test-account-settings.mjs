import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import bcrypt from "bcryptjs";
import authModel from "../../src/features/auth/model.ts";

// Run the actual route handlers; replace only external storage, session and HTTP adapters.
function route(name) {
  const updates = [];
  const session = { sessionVersion: 1, saved: 0, async save() { this.saved++; } };
  class ServiceError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
  const dependencies = {
    "@/lib/service-error": { ServiceError },
    "@/lib/auth-rate-limit": { getRequestIp: () => "127.0.0.1", consumeQuestionLimit: async () => {} },
    "@/lib/api-errors": { apiErrorResponse(error) {
      if (!(error instanceof ServiceError)) throw error;
      return Response.json({ error: error.message }, { status: error.code === "NOT_FOUND" ? 404 : 400 });
    } },
    "@/lib/request-capacity": { withRequestCapacity: handler => handler },
    "next/server": { NextResponse: Response },
    "@/lib/db": { prisma: { user: {
      async findUnique() { return { id: 7, securityAnswerHash: await bcrypt.hash("北京", 4) }; },
      async update(query) { updates.push(query); return { sessionVersion: 2 }; },
    } } },
    "@/lib/auth": {
      async requireAuth() { return { userId: 7 }; },
      async authenticate() { return { ok: true, user: { userId: 7 } }; },
      hashPassword: value => bcrypt.hash(value, 4),
      verifyPassword: (value, hash) => bcrypt.compare(value, hash),
    },
    "@/lib/session": { async getSession() { return session; } },
    "@/lib/request-validation": { readJsonRequest: req => req.json(), async tryReadJsonRequest(req) { return { ok: true, value: await req.json() }; } },
    "@/features/auth/model": authModel,
  };
  function load(file) {
  const compiled = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, require(id) {
    assert.ok(id in dependencies, "unmocked dependency " + id);
    return dependencies[id];
  } }, { filename: file.pathname });
  return exports;
  }
  dependencies["@/features/auth/server/security-question"] = load(new URL("../../src/features/auth/server/security-question.ts", import.meta.url));
  const exports = load(new URL("../../src/app/api/auth/" + name + "/route.ts", import.meta.url));
  return { updates, session, post: body => exports.POST(new Request("http://localhost/api/auth/" + name, {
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
    const response = await r.post({ securityQuestion: "你的出生城市是？", securityAnswer: answer });
    assert.equal(response.status, 400);
    assert.equal(r.updates.length, 0);
    assert.equal(r.session.saved, 0);
  }
});
test("security answer setup normalizes a recoverable answer and rejects an oversized question", async () => {
  const answer = "中".repeat(24);
  const r = route("security-question");
  assert.equal((await r.post({ securityQuestion: "你的出生城市是？", securityAnswer: " " + answer + " " })).status, 200);
  assert.equal(await bcrypt.compare(authModel.normalizeSecurityAnswer(answer), r.updates[0].data.securityAnswerHash), true);
  const bad = route("security-question");
  assert.equal((await bad.post({ securityQuestion: "__custom__", customQuestion: "问".repeat(256), securityAnswer: "北京" })).status, 400);
  assert.equal(bad.updates.length, 0);
});

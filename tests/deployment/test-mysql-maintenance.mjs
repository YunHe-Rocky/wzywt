import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mysqlTarget, purgePlan } from "../../scripts/maintenance/mysql-target.mjs";
import { maintainDatabase } from "../../scripts/maintenance/mysql-maintenance.mjs";

test("backup and purge use the exact URL TCP host/port/user and do not expose password in arguments", () => {
  const url = "mysql://service:secret%3Avalue@[::1]:4407/arena";
  const target = mysqlTarget(url), purge = purgePlan(url, 30);
  assert.deepEqual(target.connectionArgs, ["--protocol=TCP", "--host=::1", "--port=4407", "--user=service"]);
  assert.deepEqual(purge.args.slice(0, 4), target.connectionArgs);
  assert.equal(purge.password, "secret:value");
  assert.ok(!purge.args.join(" ").includes("secret"));
  assert.throws(() => purgePlan(url, "30); DROP DATABASE arena"), /BINLOG/);
});

test("maintenance ignores conflicting legacy connection variables and never purges after a failed or empty backup", () => {
  const directory = mkdtempSync(join(tmpdir(), "wzywt-mysql-maintenance-"));
  const env = { DATABASE_URL: "mysql://selected:private@127.0.0.1:4407/target",
    DEPLOY_PROJECT_NAME: "fixture", BACKUP_DIR: directory, MYSQL_HOST: "other", MYSQL_PORT: "3306", MYSQL_USER: "other", MYSQL_PASSWORD: "wrong" };
  try {
    for (const status of [1, 0]) {
      let calls = 0;
      assert.throws(() => maintainDatabase(env, () => { calls++; return { status }; }), /backup|Backup/);
      assert.equal(calls, 1);
    }
    const calls = [];
    const result = maintainDatabase(env, (bin, args, options) => {
      calls.push({ bin, args, options });
      if (calls.length === 1) writeFileSync(join(directory, "fixture-20261117000000.sql"), "SQL backup");
      return { status: 0 };
    });
    assert.equal(result.purged, true);
    assert.equal(calls[0].options.env.DATABASE_URL, env.DATABASE_URL);
    assert.deepEqual(calls[1].args.slice(0, 4), ["--protocol=TCP", "--host=127.0.0.1", "--port=4407", "--user=selected"]);
    assert.equal(calls[1].options.env.MYSQL_PWD, "private");
    assert.ok(existsSync(result.backup));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

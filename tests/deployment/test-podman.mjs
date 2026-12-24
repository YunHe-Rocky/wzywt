import assert from "node:assert/strict";
import test from "node:test";
import { createPodman, podmanLimits } from "../../scripts/compose/podman.mjs";
import { buildArgs, owner, roleLabel, jobLabel, parseJob, qualify, runSpec } from "../../scripts/compose/podman-run.mjs";
import { assertLiveLimits } from "../../scripts/compose/compose-capacity.mjs";

const token = "a $secret with spaces";
const web = {
  image: "wzywt:v2", build: { context: ".", target: "runtime", args: { NODE_IMAGE: "node:24" } },
  cpus: 0.5, mem_limit: "256m", pids_limit: 64, environment: { SESSION_SECRET: token },
  logging: { options: { "max-size": "10m" } }, init: true, restart: "unless-stopped",
  security_opt: ["no-new-privileges:true"], cap_drop: ["ALL"], stop_grace_period: "5m10s",
  healthcheck: { test: ["CMD", "node", "health.mjs"], interval: "5s", timeout: "3s", retries: 3 },
  ports: [{ published: "18001", target: 8001, host_ip: "127.0.0.1" }], command: ["web"],
  volumes: [{ type: "volume", source: "media", target: "/app/data/media" }],
};
const model = { name: "demo", services: { web, cron: web, "mysql-client": {
  ...web, image: "mysql:8.4", build: undefined, entrypoint: ["sh", "-ec"], volumes: [],
} }, volumes: { media: { name: "demo_media" } } };

test("native builds qualify registries and scope local images by project", () => {
  assert.equal(qualify("repo/app:v1"), "docker.io/repo/app:v1");
  assert.equal(qualify("registry:5050/custom/node:24"), "registry:5050/custom/node:24");
  const args = buildArgs(model, "web");
  assert.ok(args.includes("localhost/demo/wzywt:v2"));
  assert.ok(args.includes("NODE_IMAGE=docker.io/library/node:24"));
});

test("Podman limits accept quota/period while refusing unlimited or conflicting CPUs", () => {
  const conf = { CpuQuota: 50000, CpuPeriod: 100000, Memory: 268435456, PidsLimit: 64 };
  assertLiveLimits("web", web, podmanLimits(conf));
  for (const mismatch of [{ CpuPeriod: 0 }, { CpuQuota: -1 }, { NanoCpus: 1e9 }, { Memory: 0 }, { PidsLimit: -1 }]) {
    assert.throws(() => assertLiveLimits("web", web, podmanLimits({ ...conf, ...mismatch })), /limits/);
  }
});

test("Podman preserves limits and secrets, isolates migration jobs and streams SQL over stdin", () => {
  const { args, environment } = runSpec(model, "web", null, {});
  for (const value of ["--pull=never", "127.0.0.1:18001:8001", "310", "268435456", "0.5", "64", "demo_media:/app/data/media:rw"]) {
    assert.ok(args.includes(value), value);
  }
  assert.equal(environment.SESSION_SECRET, token);
  assert.ok(!args.join(" ").includes(token));
  const job = parseJob(model, ["--rm", "--no-deps", "-T", "--volume", "/original:/import/media:ro", "--entrypoint", "node", "cron", "copy.mjs"]);
  const copy = runSpec(model, "cron", job, {}).args;
  assert.ok(copy.includes("/original:/import/media:ro") && copy.includes("label=disable"));
  assert.ok(!copy.includes("--restart") && !copy.includes("--publish") && !args.includes("label=disable"));
  assert.throws(() => runSpec(model, "cron", { ...job, mounts: ["/original:/import/media:Z"] }, {}), /Unsafe/);
  const sql = parseJob(model, ["--name", "demo-sql", "--no-deps", "-T", "mysql-client", "exec mysql"]);
  const restore = runSpec(model, sql.role, sql, {}, "private.sql").args;
  assert.ok(restore.includes("--interactive") && !restore.includes("private.sql"));
  assert.deepEqual(restore.slice(-2), ["docker.io/library/mysql:8.4", "exec mysql"]);
});

function project({ owned = true, volume = true, job = false } = {}) {
  const calls = [];
  const adapter = createPodman(([flag, ...args], opts) => {
    assert.equal(flag, "--remote=false");
    assert.equal(opts.binary, "podman");
    calls.push(args.join(" "));
    switch (args.join(" ").split(" ", 2).join(" ")) {
      case "info --format": return JSON.stringify({ host: { cgroupVersion: "v2", memTotal: 8 * 1024 ** 3 } });
      case "volume ls": return volume ? "demo_media" : "";
      case "network ls": return "demo_default";
      case "volume inspect":
      case "network inspect": return JSON.stringify([{ labels: { [owner]: owned ? "demo" : "foreign" } }]);
      case "ps --all": return "existing-id";
      case "container inspect": return JSON.stringify([{ Id: "existing-id", State: { Status: "running" },
        Config: { Labels: { [owner]: "demo", [roleLabel]: "web", [jobLabel]: String(job) } } }]);
      default: return "";
    }
  }, {});
  return { calls, ...adapter.project(model, "update") };
}
test("child signal preflight runs under the selected OCI runtime before deployment", () => {
  const here = { ...model, services: { ...model.services, migrate: web } };
  const commands = [];
  const adapter = createPodman(args => {
    commands.push(args);
    if (args.includes("info")) return '{"host":{"cgroupVersion":"v2"}}';
    if (args.includes("run")) throw new Error("signal denied");
  }, {}, "runc");
  assert.throws(() => adapter.project(here, "update").command(["build", "web"]), /signal preflight/);
  const probe = commands.at(-1);
  assert.ok(probe.includes("--runtime=runc") && probe.includes("no-new-privileges"));
  assert.ok(probe.includes("--rm") && !probe.includes("--detach"));
  assert.throws(() => createPodman(null, {}, "/path/to/other"), /PODMAN_OCI_RUNTIME/);
});

test("upgrade refuses unowned, missing or occupied targets before stopping any writer", () => {
  assert.throws(() => createPodman(null, { CONTAINER_HOST: "ssh://host" }), /local Podman/);
  for (const input of [{ owned: false }, { volume: false }, { job: true }]) {
    const f = project(input);
    assert.throws(() => f.preflight(), /unowned|Missing|active/);
    assert.ok(!f.calls.some(c => /stop|create|^rm /.test(c)));
  }
  const f = project();
  f.preflight();
  f.command(["down"]);
  assert.deepEqual(f.calls.slice(-2), ["stop existing-id", "rm existing-id"]);
});

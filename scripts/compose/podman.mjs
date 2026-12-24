import { buildArgs, jobLabel, network, owner, parseJob, roleLabel, runSpec } from "./podman-run.mjs";
import { assertLiveLimits } from "./compose-capacity.mjs";

export function podmanLimits(config) {
  const quota = Number(config.CpuQuota ?? config.CPUQuota);
  const period = Number(config.CpuPeriod ?? config.CPUPeriod);
  const nano = Number(config.NanoCpus ?? config.NanoCPUs);
  const ratio = quota > 0 && period > 0 ? Math.round(1e9 * quota / period) : 0;
  return { ...config, NanoCpus: Math.max(ratio, nano > 0 ? nano : 0) };
}

export function createPodman(execute, environment, runtime = "") {
  if (!["", "runc", "crun"].includes(runtime)) throw new Error("PODMAN_OCI_RUNTIME must be runc, crun or empty");
  if (environment.CONTAINER_HOST || environment.CONTAINER_CONNECTION || environment.DOCKER_HOST || environment.DOCKER_CONTEXT) {
    throw new Error("Use local Podman only. Unset remote container endpoints and contexts first.");
  }
  const cli = (args, options = {}) => {
    const select = runtime && args[0] === "run" ? ["--runtime=" + runtime] : [];
    return execute(["--remote=false", ...select, ...args], { binary: "podman", environment, ...options });
  };
  const read = args => cli(args, { capture: true }).trim();
  const json = args => JSON.parse(read(args));
  const info = json(["info", "--format", "json"]);
  const host = info.host ?? info.Host;
  if (!host || (host.cgroupVersion ?? host.CgroupVersion) !== "v2") throw new Error("Local Podman with cgroup v2 is required");
  const memory = Number(host.memTotal ?? host.MemTotal);
  const inspect = id => json(["container", "inspect", id])[0];
  const limits = id => podmanLimits(inspect(id).HostConfig);
  const remove = id => cli(["rm", id], { capture: true });
  return { memory, limits, remove, project };

  function project(model, action) {
    const label = owner + "=" + model.name;
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(model.name)) throw new Error("Invalid Podman project name");
    const list = () => {
      const ids = read(["ps", "--all", "--no-trunc", "--filter", "label=" + label, "--format", "{{.ID}}"]);
      if (!ids) return [];
      return json(["container", "inspect", ...ids.split(/\s+/)]).map(item => {
        const labels = item.Config.Labels;
        if (labels[owner] !== model.name || !labels[roleLabel]) throw new Error("Unexpected Podman container identity");
        return { ID: item.Id, Service: labels[roleLabel], State: item.State.Status, Job: labels[jobLabel] === "true" };
      });
    };
    const services = () => list().filter(row => !row.Job);
    function ensure(kind, name, create) {
      const names = read([kind, "ls", "--format", "{{.Name}}"]).split(/\s+/);
      if (!names.includes(name)) {
        if (!create) throw new Error("Missing Podman " + kind + " " + name + ". Check the project, user and storage before continuing.");
        cli([kind, "create", "--label", label, name], { capture: true });
      }
      const resource = json([kind, "inspect", name])[0];
      if ((resource.Labels ?? resource.labels)?.[owner] !== model.name) {
        throw new Error("Refusing to adopt unowned Podman " + kind + " " + name);
      }
    }
    function preflight() {
      const rows = list();
      if (rows.some(c => c.Job && !["exited", "stopped"].includes(c.State))) {
        throw new Error("A maintenance job is still active. Inspect podman ps -a before proceeding.");
      }
      if (action === "prepare" && rows.some(c => !c.Job && ["web", "cron"].includes(c.Service))) {
        throw new Error("prepare requires a dedicated migration project without existing writers");
      }
      const create = ["prepare", "up"].includes(action) && !rows.length;
      const names = new Set(Object.values(model.services).flatMap(s => (s.volumes || [])
        .filter(v => v.type === "volume").map(v => model.volumes[v.source].name)));
      for (const name of names) ensure("volume", name, create);
      ensure("network", network(model), create);
      if (action === "update") {
        for (const role of ["mysql", "redis"]) {
          if (model.services[role] && !rows.some(row => !row.Job && row.Service === role)) {
            throw new Error("Missing " + role + " container. Check the project and datastore versions before starting it with up.");
          }
        }
      }
    }
    function waitHealthy(row, deadline) {
      for (;;) {
        const { State } = inspect(row.ID);
        if (!["running", "restarting"].includes(State.Status) || Date.now() > deadline) {
          throw new Error("Podman " + row.Service + " did not become healthy. Inspect podman logs " + row.ID);
        }
        if ((State.Health ?? State.Healthcheck)?.Status === "healthy") return;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
      }
    }
    function up(args) {
      const index = args.indexOf("--wait-timeout");
      if (index < 0) throw new Error("Missing readiness timeout");
      const existing = services();
      const pending = [];
      for (const role of args.slice(index + 2)) {
        const row = existing.find(c => c.Service === role);
        if (row && args.includes("--no-recreate")) {
          if (row.State !== "running") read(["start", row.ID]);
          pending.push(row);
          continue;
        }
        if (["mysql", "redis"].includes(role) && row) throw new Error("Refusing to replace a datastore");
        if (args.includes("--no-build")) throw new Error("Original container is missing for " + role);
        if (row) {
          if (row.State === "running") cli(["stop", row.ID]);
          remove(row.ID);
        }
        const spec = runSpec(model, role, null, environment);
        const ID = cli(spec.args, { environment: spec.environment, capture: true, diagnostics: true }).trim();
        pending.push({ ID, Service: role });
      }
      const deadline = Date.now() + Number(args[index + 1]) * 1000;
      for (const row of pending) {
        waitHealthy(row, deadline);
        if (!args.includes("--no-recreate")) assertLiveLimits(row.Service, model.services[row.Service], limits(row.ID));
      }
    }
    function command([cmd, ...args], options = {}) {
      if (cmd === "ps" && args.includes("--format")) return JSON.stringify(services());
      if (cmd === "ps") return cli(["ps", "--all", "--filter", "label=" + label]);
      if (cmd === "build") {
        cli(buildArgs(model, "web"));
        // Some crun/AppArmor combinations deny even a signal between two
        // processes in the same container. Check before stopping writers.
        const probe = parseJob(model, ["--rm", "--entrypoint", "sh", "migrate", "-ec",
          'sleep 3 & p=$!; kill -TERM "$p"; wait "$p" || test "$?" = 143']);
        const spec = runSpec(model, "migrate", probe, environment);
        try { cli(spec.args, { environment: spec.environment, capture: true }); }
        catch {
          throw new Error("Podman child signal preflight failed. Check the OCI runtime, init and AppArmor logs. For crun signal denials install runc and set PODMAN_OCI_RUNTIME=runc.");
        }
        if (args.includes("ocr")) cli(buildArgs(model, "ocr"));
        return;
      }
      if (cmd === "up") return up(args);
      if (cmd === "run") {
        const job = parseJob(model, args);
        const spec = runSpec(model, job.role, job, environment, options.inputFile);
        return cli(spec.args, { ...options, environment: spec.environment });
      }
      if (cmd === "exec" && args[0] === "-T") {
        const row = services().find(c => c.Service === args[1] && c.State === "running");
        if (!row) throw new Error("Podman service unavailable: " + args[1]);
        return cli(["exec", row.ID, ...args.slice(2)], options);
      }
      if (cmd === "logs") {
        const ids = services().filter(c => !args[3] || c.Service === args[3]).map(c => c.ID);
        if (ids.length) cli(["logs", "--follow", "--tail", "100", ...ids]);
        return;
      }
      if (cmd === "stop" || cmd === "down") {
        if (cmd === "down" && list().some(c => c.Job && c.State === "running")) throw new Error("Maintenance job in progress");
        const rows = services().filter(c => cmd === "down" || args.includes(c.Service));
        // Drain writers before stopping their dependencies. Never use rm -v.
        for (const row of rows.sort((a, b) => Number(["mysql", "redis"].includes(a.Service)) - Number(["mysql", "redis"].includes(b.Service)))) {
          if (!["exited", "stopped", "created"].includes(row.State)) cli(["stop", row.ID]);
          if (cmd === "down") remove(row.ID);
        }
        return;
      }
      throw new Error("Unsupported Podman operation " + cmd);
    }
    return { command, preflight };
  }
}

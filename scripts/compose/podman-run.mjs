import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { memoryBytes } from "./compose-capacity.mjs";

export function composeProvider(env) {
  if (env.PODMAN_COMPOSE_PROVIDER) return env.PODMAN_COMPOSE_PROVIDER;
  return [join(homedir(), ".docker/cli-plugins"), "/usr/local/lib/docker/cli-plugins",
    "/usr/local/libexec/docker/cli-plugins", "/usr/libexec/docker/cli-plugins", "/usr/lib/docker/cli-plugins"]
    .map(dir => join(dir, "docker-compose")).find(path => existsSync(path)) || "docker-compose";
}

export function qualify(image) {
  if (!image || image.startsWith("-")) throw new Error("Invalid image reference");
  if (!image.includes("/")) return "docker.io/library/" + image;
  return /^(localhost|[^/]+[.:][^/]*)\//.test(image) ? image : "docker.io/" + image;
}

export function localImage(model, name) {
  const image = model.services[name].image;
  return model.services[name].build ? "localhost/" + model.name + "/" + image : qualify(image);
}

export function buildArgs(model, name) {
  const { build } = model.services[name];
  const args = ["build", "--layers", "--tag", localImage(model, name)];
  if (build.target) args.push("--target", build.target);
  if (build.args?.NODE_IMAGE) args.push("--build-arg", "NODE_IMAGE=" + qualify(build.args.NODE_IMAGE));
  return [...args, build.context];
}

function seconds(value) {
  const parts = /^(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
  if (!parts) throw new Error("Unsupported stop grace period");
  return 60 * Number(parts[1] || 0) + Number(parts[2] || 0);
}

// The manager has a small, closed set of one-shot jobs. Do not forward arbitrary
// Compose flags to Podman or let jobs inherit service ports/restart policies.
export function parseJob(model, argv) {
  const job = { flags: [], mounts: [] };
  let i = 0;
  for (; i < argv.length && argv[i].startsWith("-"); i++) {
    const arg = argv[i];
    if (arg === "--rm") job.flags.push(arg);
    else if (arg === "--name") job.name = argv[++i];
    else if (arg === "--entrypoint") job.entrypoint = [argv[++i]];
    else if (arg === "--volume") job.mounts.push(argv[++i]);
    else if (arg === "--user") job.user = argv[++i];
    else if (arg === "--cap-add") job.flags.push(arg, argv[++i]);
    else if (!["-T", "--no-deps"].includes(arg)) throw new Error("Unsupported job option " + arg);
  }
  job.role = argv[i];
  if (!Object.hasOwn(model.services, job.role)) throw new Error("Unknown Podman job");
  job.command = argv.slice(i + 1);
  return job;
}

export const owner = "org.wzywt.project";
export const roleLabel = "org.wzywt.service";
export const jobLabel = "org.wzywt.job";
export const network = model => model.name + "_default";

export function runSpec(model, role, job, environment, inputFile) {
  const service = model.services[role];
  const name = job ? job.name : model.name + "-" + role;
  const args = ["run", "--network", network(model), "--label", owner + "=" + model.name,
    "--label", roleLabel + "=" + role, "--label", jobLabel + "=" + Boolean(job),
    "--memory", String(memoryBytes(service.mem_limit)), "--cpus", String(service.cpus),
    "--pids-limit", String(service.pids_limit), "--log-driver", "k8s-file",
    "--log-opt", "max-size=" + service.logging.options["max-size"]];
  if (name) args.push("--name", name);
  if (service.build) args.push("--pull=never");
  if (service.init) args.push("--init");
  if (job) {
    args.push(...job.flags);
    if (inputFile) args.push("--interactive");
    // Legacy uploads must stay read-only with their original SELinux labels.
    // Only the short-lived, local copy/cleanup job gets this exception.
    if (job.mounts.length) args.push("--security-opt", "label=disable");
    for (const path of job.mounts) {
      if (!/^[^:\n]+:(?:\/import\/(?:media|avatars|heroes):ro|\/cleanup-backup)$/.test(path)) {
        throw new Error("Unsafe Podman maintenance mount");
      }
      args.push("--volume", path);
    }
  } else {
    args.push("--detach", "--network-alias", role, "--restart", service.restart);
    if (service.stop_grace_period) args.push("--stop-timeout", String(seconds(service.stop_grace_period)));
    const hc = service.healthcheck;
    const [kind, ...test] = hc.test;
    args.push("--health-cmd", kind === "CMD" ? JSON.stringify(test) : test[0],
      "--health-interval", hc.interval, "--health-retries", String(hc.retries), "--health-timeout", hc.timeout);
    if (hc.start_period) args.push("--health-start-period", hc.start_period);
    for (const port of service.ports || []) {
      const host = port.host_ip || "0.0.0.0";
      args.push("--publish", (host.includes(":") ? "[" + host + "]" : host) + ":" + port.published + ":" + port.target);
    }
  }
  if (job?.user || service.user) args.push("--user", job?.user || service.user);
  for (const capability of service.cap_drop || []) args.push("--cap-drop", capability);
  for (const capability of service.cap_add || []) args.push("--cap-add", capability);
  for (const opt of service.security_opt || []) args.push("--security-opt", opt.replace(/^no-new-privileges:true$/, "no-new-privileges"));
  if (Object.values(service.environment || {}).some(value => /^(?:https?:\/\/)?host-machine(?:[:/]|$)/.test(value))) {
    for (const host of service.extra_hosts || []) args.push("--add-host", host.replace("=", ":"));
  }
  for (const volume of service.volumes || []) {
    // A one-shot job should never see the YunAxis token, SDK or management socket.
    if (job && volume.type === "bind" && !volume.target.startsWith("/app/")) continue;
    const source = volume.type === "volume" ? model.volumes[volume.source].name : volume.source;
    if (source.includes(":") || (volume.type === "bind" && !existsSync(source))) throw new Error("Invalid Podman mount for " + volume.target);
    args.push("--volume", source + ":" + volume.target + (volume.read_only ? ":ro" : ":rw"));
  }
  const env = { ...environment };
  for (const [key, value] of Object.entries(service.environment || {})) {
    if (value === null) continue;
    // --env KEY reads the child environment. Never put passwords in ps(1).
    args.push("--env", key);
    env[key] = String(value);
  }
  const entry = job?.entrypoint || service.entrypoint;
  if (entry?.length) args.push("--entrypoint", JSON.stringify(entry));
  args.push(localImage(model, role), ...(job?.command.length ? job.command : service.command || []));
  return { args, environment: env };
}

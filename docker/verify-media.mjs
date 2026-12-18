import { mkdtemp, rmdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runtimeEnvironment } from "./runtime-env.mjs";
import { assertContainerStorage } from "../scripts/compose/compose-storage.mjs";

assertContainerStorage();
Object.assign(process.env, runtimeEnvironment(process.env));
const temp = await mkdtemp(join(tmpdir(), "media-check-"));
const manifest = join(temp, "manifest.json");
try {
  process.argv[2] = manifest;
  await import("../scripts/maintenance/media-manifest.mjs");
} finally {
  await rm(manifest, { force: true });
  await rmdir(temp);
}

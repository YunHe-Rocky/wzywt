import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { test } from "node:test";
import { loadDockerConfig } from "../../scripts/compose/compose-config.mjs";
import { parseArguments } from "../../scripts/compose.mjs";
import { directoryInventory, isGeneratedPath } from "../../scripts/quality/repository-layout.mjs";

const root = resolve(import.meta.dirname, "../..");
const read = (file) => readFileSync(resolve(root, file), "utf8");

test("documentation and all maintained directory guide links resolve", () => {
  const files = new Set(["README.md", "AGENTS.md", "导读.md",
    ...directoryInventory().map(entry => entry["导读"]).filter(Boolean),
    ...readdirSync(resolve(root, "docs"), { recursive: true })
      .filter(file => file.endsWith(".md"))
      .map(file => "docs/" + file.replaceAll("\\", "/"))]);
  const missing = [];
  for (const file of files) {
    for (const match of read(file).matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      let target = match[1].trim().replace(/^<(.+)>$/, "$1").split("#")[0];
      if (!target || /^[a-z]+:/i.test(target) || target.startsWith("//")) continue;
      try { target = decodeURIComponent(target); } catch { /* Keep literal target for the error. */ }
      const absolute = resolve(root, dirname(file), target);
      const projectPath = relative(root, absolute).replaceAll("\\", "/");
      // Optional local renders/downloads are absent in a clean source checkout.
      // Source, documentation and fixed test inputs must always exist.
      if (!existsSync(absolute) && !isGeneratedPath(projectPath)) missing.push(file + " -> " + match[1]);
    }
  }
  assert.deepEqual(missing, []);
});

test("every documentation directory has a Chinese guide listing its contents", () => {
  const problems = [];
  const visit = (directory) => {
    const guide = resolve(directory, "导读.md");
    if (!existsSync(guide)) {
      problems.push(`${directory}: missing 导读.md`);
      return;
    }
    const targets = new Set([...readFileSync(guide, "utf8").matchAll(/\[[^\]]*\]\(([^)]+)\)/g)]
      .map((match) => match[1].split("#")[0])
      .filter((target) => target && !/^[a-z]+:/i.test(target))
      .map((target) => resolve(directory, decodeURIComponent(target))));
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === "导读.md") continue;
      if (entry.name !== "tmp" && !/\p{Script=Han}/u.test(entry.name)) {
        problems.push(`${directory}/${entry.name}: use a Chinese name`);
      }
      const child = resolve(directory, entry.name);
      const destination = entry.isDirectory() ? resolve(child, "导读.md") : child;
      if (!targets.has(destination)) problems.push(`${guide}: does not list ${entry.name}`);
      if (entry.isDirectory()) visit(child);
    }
  };
  visit(resolve(root, "docs"));
  assert.deepEqual(problems, []);
});

test("documented compose manager commands are accepted by the argument parser", () => {
  const files = ["README.md", "docs/运维/容器部署.md", "docs/运维/维护指南.md"];
  let count = 0;
  for (const file of files) {
    for (const match of read(file).matchAll(/^node scripts\/compose\.mjs ([^\r\n]+)$/gm)) {
      const args = match[1].trim().split(/\s+/);
      assert.doesNotThrow(() => parseArguments(args), `${file}: ${match[0]}`);
      count += 1;
    }
  }
  assert.ok(count >= 25, "expected the end-to-end runbook commands to be covered");
});

test("single environment template, runbook and architecture agree on storage and backup contracts", () => {
  const template = loadDockerConfig(resolve(root, ".env.example"));
  const runbook = read("docs/运维/容器部署.md");
  const architecture = read("docs/架构/容器运行架构.md");
  assert.match(runbook, /docker compose up -d/);
  assert.ok(Object.hasOwn(template, "COMPOSE_FILE"));
  assert.match(template.COMPOSE_PROFILES, /MYSQL_MODE.*OCR_MODE/);
  for (const key of ["STORAGE_MODE", "OSS_MOUNT_PATH", "OSS_DATA_PATH", "COMPOSE_BACKUP_DIR", "MYSQL_MODE", "MYSQL_HOST", "MYSQL_PORT", "OCR_MODE"]) {
    assert.ok(Object.hasOwn(template, key), `${key} missing from unified environment template`);
    assert.ok(runbook.includes(key), `${key} missing from deployment runbook`);
  }
  for (const service of ["web", "cron", "mysql", "redis", "storage-init", "migrate", "ocr"]) {
    assert.ok(architecture.includes(`\`${service}\``), `${service} missing from runtime architecture`);
  }
  for (const artifact of ["database.sql", "media.tar.gz", "hero-assets.tar.gz", "manifest.json"]) {
    assert.ok(runbook.includes(artifact), `${artifact} missing from runbook`);
    assert.ok(architecture.includes(artifact), `${artifact} missing from architecture`);
  }
  for (const required of ["remoteUploadVerified", "findmnt", "fuse.rclone", "prisma migrate deploy", "电脑", "手机", "恢复演练"]) {
    assert.ok(runbook.includes(required), `${required} missing from implementation acceptance`);
  }
});

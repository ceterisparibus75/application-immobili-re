import assert from "node:assert/strict";
import { readFile, readdir, rm, symlink } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseTOML } from "confbox/toml";

const root = fileURLToPath(new URL("../../", import.meta.url));
const safe = { PATH: process.env.PATH, CVD_CERTS_DIR: process.env.CVD_CERTS_DIR };
const staging = spawnSync("sh", ["ops/transfers/context.sh"], { cwd: root, env: safe, encoding: "utf8" });
assert.equal(staging.status, 0, staging.stderr);
const stage = staging.stdout.trim();
assert.match(stage, /\/mygestia-worker\.[a-zA-Z0-9]{8}$/);
try {
  const files = await readdir(stage, { recursive: true });
  assert.ok(
    files.every(
      (f) =>
        !f.startsWith(".") &&
        !f.includes("/.") &&
        !f.endsWith(".env") &&
        !f.startsWith("node_modules") &&
        !f.includes("generated"),
    ),
  );
  const config = parseTOML(await readFile(join(stage, "fly.toml"), "utf8"));
  assert.equal(config.files[0].guest_path, "/etc/mygestia-ca.crt");
  assert.equal(config.files[0].local_path, "mg-supa-ca.crt");
  const { X509Certificate } = await import("node:crypto");
  const ca = new X509Certificate(await readFile(join(stage, "mg-supa-ca.crt")));
  assert.ok(ca.ca && Date.parse(ca.validTo) > Date.now());
  assert.equal(config.restart[0].policy, "always");
  assert.equal(config.mounts[0].destination, "/var/lib/clamav");
  assert.equal(config.mounts[0].scheduled_snapshots, false);
  assert.equal(config.vm[0].persist_rootfs, "never");
  assert.ok(!config.services && !config.http_service);
  assert.deepEqual(Object.keys(config.env).sort(), ["NODE_ENV", "TMPDIR"]);
  assert.equal(spawnSync("sh", ["-n", "ops/transfers/start.sh"], { cwd: stage, env: safe }).status, 0);
  // Liens dans cette copie de test uniquement. Le contexte de déploiement ne
  // dépend ni du node_modules de la machine locale, ni du client déjà généré.
  await symlink(join(root, "node_modules"), join(stage, "node_modules"));
  await symlink(join(root, "src/generated"), join(stage, "src/generated"));
  function verify(args) {
    return spawnSync(process.execPath, ["--import", "tsx", "ops/transfers/worker.ts", ...args], {
      cwd: stage,
      env: safe,
      timeout: 140000,
      encoding: "utf8",
    });
  }
  const offline = verify([]);
  assert.equal(offline.status, 1);
  assert.match(offline.stderr, /startup failed/);
  const check = verify([process.argv.includes("--clamav") ? "--check-local" : "--check-imports"]);
  assert.equal(check.status, 0, check.stderr);
  process.stdout.write(check.stdout);
} finally {
  await rm(stage, { recursive: true, force: true });
}

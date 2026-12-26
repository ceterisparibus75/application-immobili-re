import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, rm, statfs, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";

const execute = promisify(execFile);
const signal = new AbortController();
const interval = 60 * 60_000;
const stop = () => signal.abort();
const report = (event: string) => process.stdout.write("transfer-worker " + event + "\n");

function environment(test: boolean) {
  // Les variables de messagerie et d'authentification imposées par le schéma web
  // n'ont aucun usage dans ce processus. Ne jamais en importer les clés réelles.
  const ephemeral = () => randomBytes(32).toString("base64");
  Object.assign(process.env, {
    NODE_ENV: "production",
    AUTH_SECRET: ephemeral(),
    ENCRYPTION_KEY: ephemeral(),
    AUTH_URL: "https://worker.invalid",
    RESEND_API_KEY: "unused",
    EMAIL_FROM: "worker@example.invalid",
  });
  if (test) {
    process.env.DATABASE_URL = "postgresql://127.0.0.1:1/offline";
    process.env.TRANSFERS_ENABLED = "false";
  } else {
    if (
      process.env.TRANSFERS_ENABLED !== "true" ||
      !process.env.DATABASE_URL ||
      !process.env.NEXT_PUBLIC_SUPABASE_URL ||
      !process.env.SUPABASE_SERVICE_ROLE_KEY ||
      !process.env.SUPABASE_STORAGE_BUCKET ||
      process.env.SUPABASE_STORAGE_BUCKET === "mygestia-transfers"
    )
      throw Error("configuration");
    if (new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).protocol !== "https:") throw Error("configuration");
  }
  process.env.DIRECT_URL = process.env.DATABASE_URL;
}

function scannerEnv() {
  return {
    PATH: process.env.PATH,
    LANG: "C",
    NODE_ENV: process.env.NODE_ENV,
    CVD_CERTS_DIR: process.env.CVD_CERTS_DIR,
    TMPDIR: tmpdir(),
  };
}

async function probe() {
  const dir = await mkdtemp(join(tmpdir(), "mg-probe-"));
  try {
    const path = join(dir, "document");
    await writeFile(path, "MyGestia transfer check\n", { flag: "wx", mode: 0o600 });
    const { stdout, stderr } = await execute(
      "clamscan",
      [
        "--no-summary",
        "--alert-exceeds-max=yes",
        "--max-filesize=2000M",
        "--max-scansize=4000M",
        "--fail-if-cvd-older-than=2",
        path,
      ],
      { timeout: 120_000, env: scannerEnv() },
    );
    if (stderr.trim() || stdout.trim() !== path + ": OK") throw Error("scanner");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function run() {
  const mode = process.argv[2];
  if (mode && mode !== "--check-imports" && mode !== "--check-local") throw Error("mode");
  environment(!!mode);
  const { scanNext } = await import("../../src/lib/transfer-scan");
  const { prisma } = await import("../../src/lib/prisma");
  try {
    if (mode) {
      if (mode === "--check-local") await probe();
      report(mode + " ok");
      return;
    }
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    let refreshAt = 0,
      probeAt = 0,
      heartbeatAt = 0;
    while (!signal.signal.aborted) {
      let pause = 30_000;
      try {
        if (Date.now() >= refreshAt) {
          refreshAt = Date.now() + interval;
          // Un échec du miroir est toléré uniquement si les définitions en cache
          // passent encore le contrôle de fraîcheur de clamscan.
          try {
            await execute("freshclam", ["--quiet", "--stdout"], { env: scannerEnv(), timeout: 600_000 });
            report("definitions updated");
          } catch {
            console.error("transfer-worker definitions update failed");
          }
        }
        if (Date.now() >= probeAt) {
          await probe();
          probeAt = Date.now() + interval;
          report("scanner ok");
        }
        const stats = await statfs(tmpdir());
        if (stats.bavail * stats.bsize < 6_500_000_000) {
          console.error("transfer-worker insufficient temporary space");
          throw Error("space");
        }
        if (signal.signal.aborted) break;
        const outcome = await scanNext();
        if (outcome !== "empty") {
          report(outcome);
          pause = outcome === "busy" ? 1000 : 0;
        }
        if (Date.now() >= heartbeatAt) {
          heartbeatAt = Date.now() + 300_000;
          report("heartbeat");
        }
      } catch {
        console.error("transfer-worker unavailable");
        pause = 120_000;
      }
      if (pause) await wait(pause, undefined, { signal: signal.signal }).catch(() => {});
    }
  } finally {
    await prisma.$disconnect();
  }
}

run().catch(() => {
  console.error("transfer-worker startup failed");
  process.exitCode = 1;
});

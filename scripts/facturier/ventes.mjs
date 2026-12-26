// Exécution locale, accès en lecture seule. Aucun secret dans la configuration du pilote.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
process.umask(0o077);
const hash = (data) => crypto.createHash("sha256").update(data).digest("hex");
function folder(cfg, item) {
  const month =
    cfg.months[item.invoiceNumber] ||
    (item.periodStart || item.issueDate).slice(0, 7);
  assert(/^20\d\d-(0[1-9]|1[012])$/.test(month));
  const dir = path.join(
    cfg.root,
    cfg.pilot,
    "Comptabilité",
    month.slice(0, 4),
    "Produits",
    month,
  );
  assert.equal(fs.realpathSync(dir).normalize(), dir.normalize());
  return dir;
}
function archive(dir, n, data, proof) {
  assert(/^[A-Z0-9_-]{1,90}$/.test(n));
  const h = hash(data);
  assert(data.subarray(0, 5).toString() === "%PDF-" && (!proof || proof === h));
  for (const f of fs.readdirSync(dir)) {
    if (!/\.pdf$/i.test(f)) continue;
    const dest = path.join(dir, f),
      stat = fs.lstatSync(dest);
    if (
      stat.isFile() &&
      stat.size === data.length &&
      hash(fs.readFileSync(dest)) === h
    )
      return [dest, false];
  }
  const dest = path.join(
    dir,
    n + (proof ? "_envoyee_" : "_archive_") + h.slice(0, 12) + ".pdf",
  );
  const temp = path.join(dir, ".copie-" + crypto.randomUUID());
  fs.writeFileSync(temp, data, { flag: "wx", mode: 0o600, flush: true });
  try {
    fs.linkSync(temp, dest);
  } finally {
    fs.unlinkSync(temp);
  }
  assert.equal(hash(fs.readFileSync(dest)), h);
  return [dest, true];
}
async function run(cfg) {
  const req = createRequire(path.join(cfg.app, "package.json"));
  const env = req("dotenv").parse(
    fs.readFileSync(path.join(cfg.app, ".env.local")),
  );
  assert.equal(env.NEXT_PUBLIC_SUPABASE_URL, cfg.endpoint);
  const db = req("@supabase/supabase-js").createClient(
    cfg.endpoint,
    env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const list = async (query) => {
    const rows = [];
    for (let i = 0; ; i += 250) {
      const { data, error } = await query.order("id").range(i, i + 249);
      if (error) throw Error("lecture");
      rows.push(...data);
      if (data.length < 250) return rows;
    }
  };
  const invoices = await list(
    db
      .from("Invoice")
      .select("id,invoiceNumber,periodStart,issueDate,fileUrl")
      .eq("societyId", cfg.sid)
      .neq("invoiceType", "QUITTANCE")
      .in("status", [
        "VALIDEE",
        "ENVOYEE",
        "RELANCEE",
        "PAYE",
        "PARTIELLEMENT_PAYE",
        "EN_RETARD",
        "IRRECOUVRABLE",
        "LITIGIEUX",
      ]),
  );
  assert(invoices.length > 0);
  const proofs = await list(
    db
      .from("EmailDeliveryProof")
      .select("id,invoiceId,attachmentSha256")
      .eq("societyId", cfg.sid)
      .in("status", ["SENT", "DELIVERED"])
      .not("attachmentSha256", "is", null),
  );
  const cache = path.join(__dirname, "ventes.json");
  const old = fs.existsSync(cache) ? JSON.parse(fs.readFileSync(cache)) : {};
  const results = {},
    review = [];
  let added = 0,
    errors = 0;
  for (const i of invoices) {
    const n = i.invoiceNumber;
    if (!i.fileUrl) {
      review.push([n, "PDF absent"]);
      continue;
    }
    try {
      const dir = folder(cfg, i);
      const proofsFor = new Set(
        proofs
          .filter((e) => e.invoiceId === i.id)
          .map((e) => e.attachmentSha256),
      );
      assert(proofsFor.size <= 1);
      const proof = [...proofsFor][0];
      assert(
        i.fileUrl.startsWith("invoices/" + cfg.sid + "/") &&
          !/\.\.|%|\\/.test(i.fileUrl),
      );
      const prior = old[i.id];
      if (
        prior &&
        prior.source === i.fileUrl &&
        prior.proof === proof &&
        path.dirname(prior.file) === dir &&
        fs.existsSync(prior.file) &&
        fs.lstatSync(prior.file).isFile() &&
        hash(fs.readFileSync(prior.file)) === prior.sha
      ) {
        results[i.id] = prior;
        continue;
      }
      const { data, error } = await db.storage
        .from("documents")
        .download(i.fileUrl);
      if (error) throw Error("PDF");
      const b = Buffer.from(await data.arrayBuffer());
      const text = execFileSync(
        "/opt/homebrew/bin/pdftotext",
        ["-layout", "-", "-"],
        { input: b, timeout: 30000, stdio: ["pipe", "pipe", "ignore"] },
      )
        .toString()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "");
      assert(
        text.includes(cfg.pilot.replace(/[^A-Z0-9]/g, "")) &&
          text.includes(n.replace(/[^A-Z0-9]/g, "")),
      );
      const [file, created] = archive(dir, n, b, proof);
      added += Number(created);
      results[i.id] = { file, sha: hash(b), source: i.fileUrl, proof, n };
    } catch {
      review.push([n, "Vérifier la pièce, la preuve et le dossier"]);
      errors++;
    }
  }
  for (const [file, data] of [
    [cache, results],
    [path.join(__dirname, "ventes-a-verifier.json"), review],
  ]) {
    fs.writeFileSync(file + ".tmp", JSON.stringify(data));
    fs.renameSync(file + ".tmp", file);
  }
  console.log(
    "Ventes",
    Object.keys(results).length,
    "contrôlées,",
    added,
    "ajouts,",
    review.length,
    "à revoir",
  );
  if (errors) process.exitCode = 1;
}
export { archive, folder };
if (process.argv[1] === fileURLToPath(import.meta.url))
  run(
    JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8")),
  ).catch(() => {
    console.error("Lecture des ventes indisponible");
    process.exitCode = 1;
  });

// Ne lit que l'historique Prisma. Aucune résolution automatique des écarts.
import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import pg from "pg";

const root = new URL("../prisma/migrations/", import.meta.url);
const expected = new Map();
for (const dir of readdirSync(root, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  const sql = readFileSync(new URL(dir.name + "/migration.sql", root));
  expected.set(dir.name, createHash("sha256").update(sql).digest("hex"));
}
if (expected.size !== 89) throw Error("Périmètre de livraison modifié. Revue requise.");
const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!connectionString) throw Error("Connexion de contrôle absente.");
const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10000, query_timeout: 15000 });
let step = "connexion";
try {
  await client.connect();
  step = "lecture du journal";
  await client.query("BEGIN READ ONLY");
  const { rows } = await client.query(`
    SELECT migration_name, checksum, finished_at IS NOT NULL AS finished
    FROM public._prisma_migrations WHERE rolled_back_at IS NULL
  `);
  await client.query("ROLLBACK");
  step = "cohérence du journal";
  for (const row of rows) {
    if (!row.finished || !expected.has(row.migration_name) ||
        expected.get(row.migration_name) !== row.checksum) throw Error();
    expected.delete(row.migration_name);
  }
  if (expected.size) throw Error();
  console.log("89 migrations concordantes en lecture seule.");
} catch {
  console.error("Livraison suspendue sans correction automatique — " + step);
  process.exitCode = 1;
} finally {
  await client.end();
}

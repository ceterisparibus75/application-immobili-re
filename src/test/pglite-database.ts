/**
 * Base PostgreSQL embarquée pour les tests qui doivent vérifier le comportement
 * réel d'une requête (revue R17) : PGlite (PostgreSQL compilé en WebAssembly, en
 * mémoire, dans le processus de test — aucun réseau, aucune base distante), avec
 * toutes les migrations de `prisma/migrations` appliquées, exposé sur un port local
 * pour un vrai `PrismaClient` (adaptateur `pg`).
 *
 * PGlite et son serveur de connexions sont déclarés en dépendances de
 * développement, épinglés aux versions que `@prisma/dev` (Prisma) installe déjà. Clés étrangères
 * désactivées (`session_replication_role = replica`) pour insérer des lignes sans
 * construire toute la chaîne société / utilisateur.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";

export type PgliteDatabase = {
  db: PGlite;
  prisma: PrismaClient;
  close: () => Promise<void>;
};

const MIGRATIONS_DIR = join(process.cwd(), "prisma", "migrations");

export async function createPgliteDatabase(dataDir?: string): Promise<PgliteDatabase> {
  const db = new PGlite({ dataDir, extensions: { pg_trgm } });
  for (const name of readdirSync(MIGRATIONS_DIR).filter((n) => /^\d{14}_/.test(n)).sort()) {
    await db.exec(readFileSync(join(MIGRATIONS_DIR, name, "migration.sql"), "utf8"));
  }
  await db.exec("SET session_replication_role = replica");

  return connectPgliteDatabase(db);
}

export async function connectPgliteDatabase(db: PGlite): Promise<PgliteDatabase> {
  // Port local tiré au hasard ; nouvel essai s'il est occupé (revue R18).
  let server: PGLiteSocketServer | null = null;
  let port = 0;
  for (let attempt = 1; !server; attempt++) {
    port = 40000 + Math.floor(Math.random() * 20000);
    const candidate = new PGLiteSocketServer({ db, port, host: "127.0.0.1" });
    try {
      await candidate.start();
      server = candidate;
    } catch (error) {
      if (attempt >= 5) throw error;
    }
  }
  const started = server;
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`, max: 1 }),
  });

  return {
    db,
    prisma,
    close: async () => {
      await prisma.$disconnect();
      await started.stop();
      await db.close();
    },
  };
}

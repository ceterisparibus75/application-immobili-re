// Exécution sans écriture par défaut. Ne supprime jamais de fichier Storage.
import { prisma } from "../src/lib/prisma";
import { resolveLogoStoragePath } from "../src/lib/logo-path";

async function review() {
  const apply = process.argv.includes("--clear-invalid-references");
  const rows = await prisma.society.findMany({ where: { logoUrl: { not: null } }, select: { id: true, logoUrl: true } });
  const invalid = rows.filter(row => row.logoUrl && !resolveLogoStoragePath(row.logoUrl, row.id));
  let cleared = 0;
  if (apply) {
    for (const { id, logoUrl } of invalid) {
      const result = await prisma.society.updateMany({ where: { id, logoUrl }, data: { logoUrl: null } });
      cleared += result.count;
    }
  }
  console.info({ checked: rows.length, invalid: invalid.length, cleared });
}
review().catch(() => { console.error("Contrôle des logos interrompu"); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());

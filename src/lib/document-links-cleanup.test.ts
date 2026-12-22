// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("remplace les liens signés uniquement pour les chemins de la société et supporte un rejeu", async () => {
  const db = new PGlite();
  const sql = readFileSync("scripts/20261222_purge_liens_signes.sql", "utf8");
  const tables = [
    ["Document", "fileUrl", "storagePath", "societyId"],
    ["Lease", "leaseFileUrl", "leaseFileStoragePath", "societyId"],
    ["Diagnostic", "fileUrl", "fileStoragePath", "buildingId"],
  ];
  try {
    await db.exec(`CREATE TABLE "Building"(id text, "societyId" text);
      INSERT INTO "Building" VALUES ('b', 's')`);
    for (const [table, url, path, owner] of tables) {
      await db.exec(`CREATE TABLE "${table}" (id int, "${url}" text, "${path}" text, "${owner}" text);
        INSERT INTO "${table}" SELECT id, '/storage/v1/object/sign/bucket/file?token=test', p,
        '${owner === "societyId" ? "s" : "b"}' FROM
        (VALUES (1, 'documents/s/file'), (2, 'documents/other/file'), (3, null)) v(id, p)`);
    }
    for (let run = 0; run < 2; run++) {
      await db.exec(sql);
      for (const [table, url] of tables) {
        const result = await db.query(`SELECT "${url}" AS link FROM "${table}" ORDER BY id`);
        expect(result.rows).toEqual([
          { link: "documents/s/file" },
          { link: "/storage/v1/object/sign/bucket/file?token=test" },
          { link: "/storage/v1/object/sign/bucket/file?token=test" },
        ]);
      }
    }
  } finally {
    await db.close();
  }
}, 15000);

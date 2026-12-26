// Validation hors ligne d'un relevé anonyme. Ce script n'active aucun palier.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const [path, tier, maxSeconds, maxCost] = process.argv.slice(2);
assert(
  path &&
    ["10", "25"].includes(tier) &&
    Number.isFinite(+maxSeconds) &&
    +maxSeconds > 0 &&
    Number.isFinite(+maxCost) &&
    +maxCost > 0,
  "Usage : node scripts/transfers-preflight.mjs releve.json 10|25 secondes_max euros_ht_max",
);
const report = JSON.parse(readFileSync(path, "utf8"));
assert.equal(report.environment, "preproduction");
assert(Array.isArray(report.runs));
for (const gb of [2, 10, 25].filter((n) => n <= Number(tier))) {
  for (const flow of ["send", "collect"]) {
    const runs = report.runs.filter((run) => run.gb === gb && run.flow === flow);
    assert(runs.length > 0, "Mesure absente · " + gb + " Go · " + flow);
    for (const run of runs) {
      assert.equal(run.bytes, gb * 1e9);
      assert(Number.isInteger(run.files) && run.files >= Math.ceil(gb / 2) && run.files <= 50);
      assert.equal(run.clean, run.files);
      for (const check of [
        "privateStorage",
        "digestMatch",
        "resumed",
        "oversizeRejected",
        "beforeScanBlocked",
        "revoked",
        "purged",
      ])
        assert.equal(run[check], true, check + " à vérifier");
      assert(Number.isFinite(run.scanSeconds) && run.scanSeconds > 0);
      assert(
        Number.isFinite(run.seconds) && run.seconds >= run.scanSeconds && run.seconds <= Number(maxSeconds),
        "Durée hors objectif",
      );
      assert(
        Number.isFinite(run.costEur) && run.costEur >= 0 && run.costEur <= Number(maxCost),
        "Coût hors objectif",
      );
    }
    console.log(gb + " Go · " + flow + " · " + runs.length + " mesure(s) conformes aux seuils saisis");
  }
}
console.log("Relevé complet. Aucun changement de configuration.");

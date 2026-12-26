import { scanNext } from "../src/lib/transfer-scan";
import { prisma } from "../src/lib/prisma";
async function run() {
  for (let n = 0; n < 50; n++) {
    const outcome = await scanNext();
    if (outcome === "empty") break;
    if (outcome === "retry") process.exitCode = 2;
    process.stdout.write("transfer-scan " + outcome + "\n");
  }
}
run()
  .catch(() => {
    console.error("Échec du traitement antivirus");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

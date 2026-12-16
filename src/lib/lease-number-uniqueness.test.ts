import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Rattrapage du 17/12/2026 : le compteur de numéros de bail est tenu par
// société (Society.nextLeaseNumber, préfixe « BAIL » par défaut), mais le
// numéro était unique sur toute la base. La première création de bail de
// 2026 d'une deuxième société produisait « BAIL-2026-0001 », déjà pris par une
// autre société : refus de la base (P2002) et bail non créé. Le numéro est
// désormais unique par société (index « Lease_societyId_leaseNumber_key »).

const schema = readFileSync(path.join(process.cwd(), "prisma/schema.prisma"), "utf8");
const leaseModel = schema.slice(schema.indexOf("model Lease {"), schema.indexOf("\n}", schema.indexOf("model Lease {")));

describe("numéro de bail unique par société", () => {
  it("le champ leaseNumber n'est plus unique sur toute la base", () => {
    expect(leaseModel).toMatch(/^\s*leaseNumber\s+String\?(?![^\n]*@unique)/m);
  });

  it("l'unicité porte sur (societyId, leaseNumber)", () => {
    expect(leaseModel).toContain("@@unique([societyId, leaseNumber])");
  });
});

import { describe, it, expect } from "vitest";
import {
  conditionTopics,
  evaluateAcquisitions,
  engagement,
  compareAcquisitions,
  followUpDue,
} from "./dataroom-commercial";
import { proposal, type Bid } from "./dataroom-invest";
import { readWorkspace, followUp } from "./dataroom-workspace";

const now = new Date("2026-01-20T12:00Z");
const before = new Date("2026-01-13T12:00Z");
const id = "cf441aed-9743-4f34-9631-214c5740dbb8";
const invite = { openedAt: before, revokedAt: null, expiresAt: new Date(+now + 1), reminderCount: 2 };
const bid: Bid & { email: string } = {
  kind: "ACQUISITION",
  amount: 1234.56,
  email: "a@b.fr",
  id,
  requestId: id,
  createdAt: before.toISOString(),
  revision: 2,
  status: "RECEIVED",
  conditions: "",
  financing: "Mixte",
};

describe("Suivi commercial", () => {
  it("borne le score, sans bonus pour des téléchargements répétés", () => {
    const row = { opened: before, total: 4, viewed: 2, downloads: 1, contributions: 0, lastRequest: null };
    expect(engagement(row, now).score).toBe(65);
    expect(engagement({ ...row, downloads: 10000 }, now).score).toBe(65);
    expect(engagement({ ...row, viewed: 10, contributions: 2 }, now).score).toBe(100);
    expect(engagement({ ...row, opened: null, total: 0, downloads: 0 }, now).score).toBe(0);
    expect(engagement(row, new Date(+now + 1)).score).toBe(45);
  });
  it("exige un délai entier entre un jour et deux ans, les anciennes offres restent lisibles", () => {
    const body = {
      kind: bid.kind,
      requestId: id,
      revision: 1,
      amount: 1234.56,
      conditions: "",
      financing: "Mixte",
    };
    expect(proposal.safeParse(body).success).toBe(true);
    for (const closingDays of [0, 1.5, 731])
      expect(proposal.safeParse({ ...body, closingDays }).success).toBe(false);
    expect(proposal.safeParse({ ...body, closingDays: 60 }).success).toBe(true);
  });
  it("compare les dernières versions non écartées sur le même dossier en conservant le centime", () => {
    const rows = compareAcquisitions(
      [
        bid,
        { ...bid, createdAt: now.toISOString(), status: "DECLINED", email: "A@B.fr" },
        { ...bid, email: "b@b.fr", amount: 800.01 },
        { ...bid, email: "c@b.fr", amount: 799.96 },
        { ...bid, email: "d@b.fr", revision: 1 },
      ],
      2,
    );
    expect(rows.map((b) => [b.email, b.difference])).toEqual([
      ["b@b.fr", 0],
      ["c@b.fr", 0.05],
    ]);
  });
  it("ne planifie rien par défaut et valide chaque invitation", () => {
    expect(readWorkspace(null).followUps).toEqual([]);
    expect(followUp.safeParse({ id, days: 2, message: "   " }).success).toBe(false);
    expect(followUp.safeParse({ id, days: 2, message: "Bonjour" }).success).toBe(true);
  });
  it("ne relance qu’après le délai choisi, une seule fois, si l’accès est toujours ouvert", () => {
    expect(followUpDue(invite, 7, now)).toBe(true);
    expect(followUpDue(invite, 8, now)).toBe(false);
    for (const patch of [{ revokedAt: before }, { expiresAt: now }, { reminderCount: 3 }, { openedAt: null }])
      expect(followUpDue({ ...invite, ...patch }, 7, now)).toBe(false);
  });
});

it("rend vérifiables les points de l’indice et les écarts aux objectifs", () => {
  const item = engagement(
    { opened: before, total: 4, viewed: 3, downloads: 1, contributions: 2, lastRequest: now },
    now,
  );
  expect(item.points).toEqual({
    ouverture: 10,
    consultation: 30,
    téléchargement: 15,
    dépôt: 15,
    récence: 20,
  });
  const result = evaluateAcquisitions(
    [
      bid,
      {
        ...bid,
        email: "b@example.invalid",
        amount: 1400,
        kind: "ACQUISITION",
        financing: "Fonds propres",
        closingDays: 60,
      },
    ],
    2,
    { floor: 1300, days: 60, financing: "Fonds propres" },
  );
  expect(result[0].gaps).toEqual([]);
  expect(result[1].gaps).toEqual(["Sous le prix cible", "Délai non précisé", "Financement différent"]);
});

it("signale les mentions même négatives sans interpréter une clause", () => {
  expect(conditionTopics("Sans prêt. Permis, départ du locataire et audit amiante.")).toEqual([
    "Financement",
    "Urbanisme",
    "Occupation",
    "Expertise",
  ]);
  expect(conditionTopics("Montant à préciser")).toEqual([]);
});

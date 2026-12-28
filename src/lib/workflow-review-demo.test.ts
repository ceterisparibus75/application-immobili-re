import { expect, it } from "vitest";
import { demoJournal, reviewDemo, type DemoContext } from "./workflow-review-demo";

// Independent annotations: expected source, hour, version, missing evidence and comparison.
const annotations = [
  ["09:10", "v1", "Accusé de remise absent", "accusé du destinataire"],
  ["10:20", "v2", "Réponse finale absente", "requête"],
  ["11:30", "v1", "Dépôt seul signalé", "preuve de remise"],
  ["14:40", "v2", "Délai dépassé", "résultat côté destinataire"],
  ["16:50", "v1", "Référence de réception ambiguë", "référence du message"],
] as const;
const cases = [
  ["review", "unique", "résultat reste incertain"],
  ["silence", "unique", "ne confirme ni remise ni échec"],
  ["retry", "unique", "Impossible de recommander une relance"],
  ["review", "doublon", null],
  ["silence", "version discordante", null],
] as const;

for (const [company, prefix, day, foreign] of [["Atlas", "AT", 27, "BO"], ["Boréal", "BO", 28, "AT"]] as const)
  for (const session of ["Matin", "Soir"] as const)
    annotations.forEach(([time, version, missing, comparison], i) => {
      const event = prefix + "-" + (i + 1);
      const journal = [...demoJournal("Atlas"), ...demoJournal("Boréal")];
      for (const [question, situation, expected] of cases) {
        it(`${company} ${session} ${event} ${question} ${situation} → ${expected ?? "abstention"}`, () => {
          const context = { company, session, event, version: situation === "version discordante" ? "v3" : version };
          const result = reviewDemo(context, context, situation === "doublon" ? journal.concat(journal) : journal, question);
          if (!expected) return expect(result).toBeNull();
          expect(result?.entry).toMatchObject({ company, event, version, missing,
            source: "Journal fictif " + event, date: day + "/12/2026 à " + time + " (Paris)" });
          expect(result?.answer).toContain(expected);
          expect(result?.advice).toContain("personne habilitée");
          expect(result?.advice).toContain(comparison);
          expect(JSON.stringify(result)).not.toContain(foreign + "-");
        });
      }
    });

it("retire les propositions obsolètes et refuse une source absente, altérée ou étrangère", () => {
  const snapshot: DemoContext = { company: "Atlas", event: "AT-1", session: "Matin", version: "v1" };
  const rows = demoJournal("Atlas");
  for (const patch of [{ session: "Soir" }, { company: "Boréal", event: "BO-1" }, { event: "AT-3" }, { version: "v2" }] as const)
    expect(reviewDemo({ ...snapshot, ...patch }, snapshot, [...rows, ...demoJournal("Boréal")], "review")).toBeNull();
  for (const input of [[], demoJournal("Boréal"), [{ ...rows[0], source: "inconnue" }], [{ ...rows[0], company: "Boréal" as const }]])
    expect(reviewDemo(snapshot, snapshot, input, "review")).toBeNull();
});

import { describe, expect, it } from "vitest";
import {
  LEGACY_REVISIONS_REDIRECTS,
  REVISIONS_PATH,
  resolveRevisionsTab,
  revisionsHref,
} from "./revisions-tabs";

describe("écran Révisions", () => {
  it("choisit l'onglet selon l'adresse", () => {
    expect(resolveRevisionsTab({})).toBe("suivi");
    expect(resolveRevisionsTab({ onglet: "indices" })).toBe("indices");
    expect(resolveRevisionsTab({ onglet: ["historique"] })).toBe("historique");
    expect(resolveRevisionsTab({ onglet: "inconnu" })).toBe("suivi");
    // Ancienne adresse de l'historique : /baux/revisions?statut=VALIDEE.
    expect(resolveRevisionsTab({ statut: "VALIDEE" })).toBe("historique");
    // Filtre du suivi venu de l'ancienne page /indices.
    expect(resolveRevisionsTab({ filtre: "bloquees" })).toBe("suivi");
  });

  it("construit les adresses des onglets", () => {
    expect(revisionsHref("suivi")).toBe("/baux/revisions");
    expect(revisionsHref("suivi", { filtre: "bloquees" })).toBe("/baux/revisions?filtre=bloquees");
    expect(revisionsHref("indices")).toBe("/baux/revisions?onglet=indices");
    expect(revisionsHref("historique", { statut: "REJETEE" })).toBe("/baux/revisions?onglet=historique&statut=REJETEE");
  });

  it("redirige définitivement /indices vers l'écran Révisions", () => {
    expect(LEGACY_REVISIONS_REDIRECTS.every((r) => r.permanent && r.source === "/indices")).toBe(true);
    // La règle avec filtre passe en premier (Next.js applique la première qui correspond).
    const [withFilter, fallback] = LEGACY_REVISIONS_REDIRECTS;
    expect(withFilter!.has).toEqual([{ type: "query", key: "filtre" }]);
    expect(withFilter!.destination).toBe(REVISIONS_PATH);
    expect(resolveRevisionsTab({ filtre: "anomalies" })).toBe("suivi");
    expect(fallback!.destination).toBe("/baux/revisions?onglet=indices");
    const query = Object.fromEntries(new URL(fallback!.destination, "https://app.test").searchParams);
    expect(resolveRevisionsTab(query)).toBe("indices");
  });
});

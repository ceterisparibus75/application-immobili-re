// Ce module pur ne connaît ni base de données, ni réseau, ni compte utilisateur.
export const sampleGuests = [
  { name: "Lina Exemple", role: "Acquéreur", email: "acquereur@example.invalid" },
  { name: "Noé Exemple", role: "Banque", email: "banque@example.invalid" },
  { name: "Alix Exemple", role: "Notaire", email: "notaire@example.invalid" },
] as const;
export type DemoRole = 0 | 1 | 2;
export const sampleDocuments = [
  {
    name: "01 · Présentation de l’actif",
    text: "Les Tilleuls · 8 lots · 610 m². Immeuble de démonstration.",
    roles: [0, 1, 2],
  },
  {
    name: "02 · État locatif anonymisé",
    text: "7 lots occupés sur 8. Loyer annuel contractuel de 84 000 € HT.",
    roles: [0, 1],
  },
  { name: "03 · Plan de financement", text: "Scénario fictif. Emprunt de 420 000 € sur 15 ans.", roles: [1] },
  { name: "04 · Titre de propriété", text: "Extrait fictif. Parcelle de démonstration AA 000.", roles: [2] },
] as const;
export type DemoStatus = "draft" | "sent" | "verified" | "signed" | "refused" | "revoked";
type Visit = { status: DemoStatus; views: number[] };
export type DemoRoom = { visits: Visit[]; events: string[] };
export function initialDemo(): DemoRoom {
  return { visits: sampleGuests.map(() => ({ status: "draft", views: [] })), events: [] };
}
export function demoFiles(visit: Visit, role: DemoRole) {
  return visit.status === "signed"
    ? sampleDocuments.flatMap((f, i) => (f.roles.some((a) => a === role) ? [{ ...f, id: i }] : []))
    : [];
}
export type DemoEvent = { role: DemoRole } & (
  { type: "invite" | "sign" | "refuse" | "revoke" } | { type: "verify"; code: string } | { type: "read"; id: number }
);
export function stepDemo(room: DemoRoom, event: DemoEvent): DemoRoom {
  const role = event.role;
  const guest = sampleGuests[role];
  const next = { ...room.visits[role] };
  let label: string;
  switch (event.type) {
    case "invite":
      if (!["draft", "refused", "revoked"].includes(next.status)) return room;
      next.status = "sent";
      next.views = [];
      label = "Invitation simulée";
      break;
    case "verify":
      if (next.status !== "sent" || event.code !== "000123") return room;
      next.status = "verified";
      label = "Code de démonstration validé";
      break;
    case "sign":
    case "refuse":
      if (next.status !== "verified") return room;
      next.status = event.type === "sign" ? "signed" : "refused";
      label = event.type === "sign" ? "Signature simulée" : "Signature refusée";
      break;
    case "revoke":
      if (next.status === "revoked" || next.status === "draft") return room;
      next.status = "revoked";
      label = "Accès révoqué";
      break;
    case "read": {
      const file = demoFiles(next, role).find((f) => f.id === event.id);
      if (!file) return room;
      next.views = Array.from(new Set([...next.views, event.id]));
      label = "Lecture de " + file.name;
      break;
    }
  }
  return {
    visits: room.visits.map((v, i) => (i === role ? next : v)),
    events: [guest.role + " · " + label, ...room.events].slice(0, 20),
  };
}

import type { getDiligence } from "@/actions/dataroom-diligence";

export type Report = Awaited<ReturnType<typeof getDiligence>>;
export const caution =
  "Contrôle indicatif des noms, catégories, étiquettes et métadonnées existantes. Vérifiez le contenu et la validité des originaux. Les pièces bancaires détectées, masquées ou occultées sont exclues.";

export function priorities(r: Report) {
  const count = (test: (c: Report["checks"][number]) => boolean) => r.checks.filter(test).length;
  return [
    { label: "À obtenir", value: count((c) => !c.source && !c.expired) },
    { label: "Échues", value: count((c) => c.expired) },
    { label: "Sous 30 jours", value: count((c) => c.renewing) },
    { label: "À vérifier", value: r.pieces.reduce((n, p) => n + p.findings.length, 0) },
  ];
}
export function summary(r: Report) {
  const n = r.pieces.reduce((sum, p) => sum + (p.rollRows ?? 0), 0);
  const compared = r.pieces.reduce((sum, p) => sum + (p.rollCompared ?? 0), 0);
  return [
    r.template + " · " + new Date(r.date).toLocaleString("fr-FR", { timeZone: "Europe/Paris" }) + " (Paris)",
    r.checks.length
      ? r.matched + " / " + r.checks.length + " exigences avec pièce candidate non échue"
      : "Aucune exigence obligatoire définie",
    r.pieces.length + " pièces examinées dont " + r.compared + " avec métadonnées liées au référentiel.",
    ...(n ? ["États locatifs · " + compared + " / " + n + " lignes rapprochées des baux."] : []),
    "Référentiels accessibles — " +
      ([r.property && "Patrimoine", r.leases && "Baux"].filter(Boolean).join(", ") || "aucun"),
  ];
}
export function status(c: Report["checks"][number]) {
  const text = c.source || (c.expired ? "Pièce échue uniquement" : "À rechercher");
  return [
    text,
    c.count > 1 && c.count + " candidats",
    c.review && "Case cochée à justifier",
    c.renewing && "Renouvellement sous 30 jours",
  ]
    .filter(Boolean)
    .join(" · ");
}

type Indexation = NonNullable<Report["indexation"]>;
type Line = Indexation["rows"][number];

export const indexationCaution =
  "Loyer théorique moins loyer en vigueur, annualisé une seule fois par bail chiffrable. Estimation HT hors factures, franchises et paliers. Ni créance ni avis juridique.";
const euros = (v: number | null) =>
  v === null ? "Non chiffré" : v.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
export function indexationMetrics(a: Indexation) {
  return [
    { label: "Baux indexés", value: String(a.rows.length) },
    { label: "Échéances à traiter", value: String(a.due) },
    { label: "Données à compléter", value: String(a.incomplete) },
    { label: "Écart annuel HT", value: euros(a.annualHT) },
  ];
}
export function indexationSummary(a: Indexation) {
  return [
    a.active +
      " baux en cours liés aux pièces ou aux états locatifs. " +
      a.unindexed +
      " sans indice configuré.",
    a.measured +
      " / " +
      a.rows.length +
      " baux indexés chiffrés. Écarts positifs · " +
      euros(a.positive) +
      " — négatifs · " +
      euros(a.negative) +
      ".",
    indexationCaution,
  ];
}
export function indexationTitle(row: Line) {
  return [row.lease, row.asset, row.index, row.state].filter(Boolean).join(" · ");
}
export function indexationDetail(row: Line) {
  return [
    "Loyer HT (" +
      row.frequency.toLowerCase() +
      ") · En vigueur " +
      euros(row.actual) +
      " · Théorique " +
      euros(row.expected) +
      " · Écart annuel " +
      euros(row.annualHT),
    row.reference,
    row.lastDue && "Dernière échéance prévue le " + row.lastDue + ".",
    row.lastEffective
      ? "Dernière révision appliquée · " +
        (row.lastScheduled ? "prévue le " + row.lastScheduled + ", " : "") +
        "effet le " +
        row.lastEffective +
        " à " +
        euros(row.lastRent) +
        " HT."
      : "Aucune révision appliquée enregistrée.",
    row.scheduled && (row.due ? "Échéance à traiter le " : "Prochaine échéance le ") + row.scheduled + ".",
    row.future && "Révision validée à effet futur le " + row.future + " à " + euros(row.futureRent) + " HT.",
    row.pendingRent !== null && "Proposition en attente de validation · " + euros(row.pendingRent) + " HT.",
    ...row.notes,
  ].filter((line): line is string => !!line);
}

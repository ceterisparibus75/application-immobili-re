"use client";
import Link from "next/link";
import { roundCents } from "@/lib/invoice-rounding";
import { useState, useRef } from "react";
import { lireIndex, correspond, type classer } from "@/lib/facturier";

const etats: Record<string, string> = {
  PENDING_REVIEW: "À contrôler",
  VALIDATED: "Validée",
  REJECTED: "Rejetée",
  PAID: "Payée",
  ARCHIVED: "Archivée",
  PAYE: "Payée",
  ENVOYEE: "Envoyée",
  EN_RETARD: "En retard",
  RELANCEE: "Relancée",
  ANNULEE: "Annulée",
  PARTIELLEMENT_PAYE: "Paiement partiel",
  IRRECOUVRABLE: "Irrécouvrable",
  VALIDEE: "Validée",
  LITIGIEUX: "Litige",
  EN_ATTENTE: "En attente",
  BROUILLON: "Brouillon",
};
const style = "rounded-md border bg-background px-3 py-2 text-sm";
export function Registre({
  lignes,
  societyId,
  admin,
}: {
  lignes: ReturnType<typeof classer>;
  societyId: string;
  admin: boolean;
}) {
  const [f, setF] = useState<Record<string, string>>({});
  const [page, setPage] = useState(0);
  const [mail, setMail] = useState<ReturnType<typeof lireIndex>>([]);
  const [info, setInfo] = useState("");
  const generation = useRef(0);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [mp, setMp] = useState(0);
  function change(k: string, v: string) {
    setF({ ...f, [k]: v });
    setPage(0);
  }
  const facets = {
    sens: "Sens",
    source: "Origine",
    etat: "Statut",
    action: "Classement",
    type: "Nature",
  } as const;
  const keys = Object.keys(facets) as (keyof typeof facets)[];
  const filtered = lignes.filter(
    (l) =>
      keys.every((k) => !f[k] || f[k] === l[k]) &&
      (!f.mois || l.date.startsWith(f.mois)) &&
      correspond(l, f.q || ""),
  );
  const attachments = mail.filter(
    (m) =>
      (!kind || m.kind === kind) &&
      m.name.toLowerCase().includes(query.toLowerCase().trim()),
  );
  return (
    <>
      {admin && (
        <details className="rounded-lg border p-4">
          <summary className="cursor-pointer font-medium">
            Apple Mail · Examiner un inventaire local
          </summary>
          <p className="my-3 text-sm">
            Choisissez l’index JSON produit sur votre Mac. Les propositions
            restent dans cet onglet. Vérifiez le destinataire et la pièce avant
            tout import. Les e-mails ne sont pas transmis.
          </p>
          <input
            type="file"
            accept=".json"
            aria-label="Index local Apple Mail"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const revision = ++generation.current;
              setInfo("Lecture locale…");
              setQuery("");
              setMail([]);
              setMp(0);
              setKind("");
              try {
                if (file.size > 10000000) throw Error();
                const a = lireIndex(await file.text(), societyId);
                if (revision !== generation.current) return;
                setMail(a);
                setInfo(a.length + " pièce(s) proposées");
              } catch {
                if (revision !== generation.current) return;
                setInfo(
                  "Index illisible, trop volumineux ou destiné à une autre société.",
                );
              }
            }}
          />
          <p role="status">{info}</p>
          {mail.length > 0 && (
            <>
              <input
                type="search"
                className={style}
                aria-label="Pièce jointe"
                placeholder="Nom du fichier"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setMp(0);
                }}
              />{" "}
              <select
                aria-label="Type de pièce"
                className={style}
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value);
                  setMp(0);
                }}
              >
                <option value="">Tous les types</option>
                {Array.from(new Set(mail.map((m) => m.kind))).map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
              <ul className="my-3 divide-y">
                {attachments.slice(mp * 25, mp * 25 + 25).map((a) => (
                  <li key={a.id} className="break-all py-2 text-sm">
                    {a.kind} · {a.name} · Mail {a.id}
                  </li>
                ))}
              </ul>
              <Pages page={mp} set={setMp} total={attachments.length} />
            </>
          )}
        </details>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        {(["À valider", "Doublon possible", "PDF à vérifier"] as const).map(
          (label) => (
            <button
              type="button"
              aria-pressed={f.action === label}
              key={label}
              onClick={() => change("action", f.action === label ? "" : label)}
              className="rounded-xl border bg-card p-4 text-left hover:bg-muted aria-pressed:border-primary"
            >
              <span className="text-sm">{label}</span>
              <strong className="block text-2xl tabular-nums">
                {lignes.filter((l) => l.action === label).length}
              </strong>
              <span className="text-xs text-muted-foreground">
                Sur tout le registre
              </span>
            </button>
          ),
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <input
          className={style}
          type="search"
          aria-label="Tiers ou numéro"
          placeholder="Tiers ou numéro"
          value={f.q || ""}
          onChange={(e) => change("q", e.target.value)}
        />
        <input
          className={style}
          type="month"
          aria-label="Mois de la facture"
          value={f.mois || ""}
          onChange={(e) => change("mois", e.target.value)}
        />
        {keys.map((k) => (
          <select
            key={k}
            className={style}
            aria-label={facets[k]}
            value={f[k] || ""}
            onChange={(e) => change(k, e.target.value)}
          >
            <option value="">{facets[k]} · Tous</option>
            {Array.from(new Set(lignes.map((l) => l[k])))
              .sort()
              .map((v) => (
                <option key={v} value={v}>
                  {etats[v] || v}
                </option>
              ))}
          </select>
        ))}
        <button
          className={style}
          onClick={() => {
            setF({});
            setPage(0);
          }}
        >
          Réinitialiser
        </button>
      </div>
      <p className="text-sm text-muted-foreground">
        {filtered.filter((l) => l.sens === "Achat").length} achat(s) ·{" "}
        {filtered.filter((l) => l.sens === "Vente").length} vente(s) · Hors
        quittances. Pour les achats non datés, la date d’import est utilisée.
      </p>
      <div className="overflow-auto rounded-lg border">
        <table className="w-full text-left text-sm">
          <thead className="bg-muted">
            <tr>
              {[
                "Date",
                "Pièce",
                "Tiers",
                "Origine",
                "Statut",
                "Classement",
                "TTC",
              ].map((h) => (
                <th className="p-3" key={h}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.slice(page * 25, page * 25 + 25).map((l) => (
              <tr className="border-t" key={l.sens + l.id}>
                <td className="p-3">{l.date.split("-").reverse().join("/")}</td>
                <td className="p-3">
                  <Link
                    className="font-semibold text-primary underline"
                    href={
                      (l.sens === "Vente"
                        ? "/facturation/"
                        : "/banque/factures-fournisseurs/") + l.id
                    }
                  >
                    {l.ref}
                  </Link>
                  <div>
                    {l.sens} · {l.type}
                  </div>
                </td>
                <td className="p-3">{l.tiers || "À identifier"}</td>
                <td className="p-3">{l.source}</td>
                <td className="p-3">{etats[l.etat] || l.etat}</td>
                <td className="p-3">{l.action}</td>
                <td className="whitespace-nowrap p-3 text-right tabular-nums">
                  {l.montant === null
                    ? "—"
                    : roundCents(l.montant).toLocaleString("fr-FR", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      }) +
                      " " +
                      l.devise}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!filtered.length && (
          <p className="p-6">Aucune pièce pour ces critères.</p>
        )}
      </div>
      <Pages page={page} set={setPage} total={filtered.length} />
    </>
  );
}
function Pages({
  page,
  set,
  total,
}: {
  page: number;
  set: (n: number) => void;
  total: number;
}) {
  return total <= 25 ? null : (
    <div className="flex items-center gap-3 text-sm">
      <button className={style} disabled={!page} onClick={() => set(page - 1)}>
        Précédent
      </button>
      {page + 1} / {Math.ceil(total / 25)}
      <button
        className={style}
        disabled={(page + 1) * 25 >= total}
        onClick={() => set(page + 1)}
      >
        Suivant
      </button>
    </div>
  );
}

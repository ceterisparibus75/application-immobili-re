"use client";
import { evaluateAcquisitions } from "@/lib/dataroom-commercial";
import type { Brochure } from "@/lib/dataroom-invest-pdf";
import { useEffect, useState } from "react";
import {
  investmentDesk,
  publishedBrochure,
  type DeskCommand,
  type InvestmentState,
} from "@/actions/dataroom-invest";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { date, eur, bidLabels, instalment, type Bid, type Summary } from "@/lib/dataroom-invest";
import { exportIndex } from "@/lib/dataroom-preparation";
import { stages } from "@/lib/dataroom-vision";
import { InvestmentSummary } from "./investment-summary";
import { PrivateSimulation } from "./investor-space";

type Props = { societyId: string; dataroomId: string; brochure?: Brochure };
type Run = (cmd: DeskCommand) => Promise<void>;
type Controls = { data: InvestmentState; run: Run };
const panel = "min-w-0 space-y-3 rounded-xl border bg-card p-4 text-sm";
const select = "block h-9 w-full rounded-lg border bg-background px-2";
function save(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
async function pdf(s: Summary, brochure?: Brochure) {
  const { investorPdf } = await import("@/lib/dataroom-invest-pdf");
  const bytes = await investorPdf(s, brochure);
  save(
    new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
    (brochure ? "Presentation-" : "Dossier-") +
      (s.debt ? "financement" : "investisseur") +
      "-" +
      s.at.slice(0, 10) +
      ".pdf",
  );
}
function payment(b: Bid) {
  return b.kind === "FINANCING" ? instalment(b.amount, b.rate, b.months) : 0;
}
function comparison({ bids }: InvestmentState) {
  const rows = bids.map((b) => [
    b.email,
    date(b.createdAt),
    b.kind === "FINANCING" ? "Financement" : "Achat",
    String(b.amount),
    b.kind === "FINANCING" ? String(b.rate) : "",
    b.kind === "FINANCING" ? String(b.months) : "",
    b.kind === "FINANCING" ? String(b.fees) : "",
    b.kind === "FINANCING" ? String(payment(b)) : b.financing,
    b.kind === "ACQUISITION" ? String(b.closingDays ?? "") : "",
    b.conditions,
    bidLabels[b.status],
    String(b.revision),
    b.id,
  ]);
  save(
    new Blob(
      [
        exportIndex([
          [
            "Invité",
            "Réception (Paris)",
            "Objet",
            "Montant EUR",
            "Taux %",
            "Mois",
            "Frais EUR",
            "Mensualité indicative ou financement",
            "Délai de signature (jours)",
            "Conditions",
            "Suivi",
            "Révision dossier",
            "Référence",
          ],
          ...rows,
        ]),
      ],
      { type: "text/csv;charset=utf-8" },
    ),
    "Propositions-confidentielles.csv",
  );
}
function Bids({ data, run }: Controls) {
  const [floor, setFloor] = useState("");
  const [days, setDays] = useState("");
  const [funds, setFunds] = useState("");
  const [priority, setPriority] = useState("price");
  const invalid =
    +floor < 0 ||
    +floor > 999999999999.99 ||
    (+days && (!Number.isInteger(+days) || +days < 1 || +days > 730)) ||
    days === "0";
  const targeted = !invalid && !!(+floor || +days || funds);
  const acquisitions = evaluateAcquisitions(data.bids, data.revision, {
    floor: invalid ? 0 : +floor,
    days: invalid ? 0 : +days,
    financing: invalid ? "" : funds,
  });
  if (priority === "speed")
    acquisitions.sort((a, b) => (a.closingDays ?? Infinity) - (b.closingDays ?? Infinity));
  if (priority === "targets") acquisitions.sort((a, b) => a.gaps.length - b.gaps.length);
  const [latest, setLatest] = useState(true);
  const seen = new Set<string>();
  const shown = data.bids.filter((b) => {
    const key = b.email + "|" + b.kind;
    if (latest && seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return (
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Propositions confidentielles · {shown.length}</h3>
        {!!data.bids.length && (
          <Button size="sm" variant="outline" type="button" onClick={() => comparison(data)}>
            Exporter l’historique CSV
          </Button>
        )}
      </div>
      {acquisitions.length > 0 && !data.truncated && (
        <div className="space-y-3 rounded-lg bg-muted/40 p-3">
          <h4 className="font-semibold">Offres d’achat à comparer · version {data.revision}</h4>
          <p className="text-xs text-muted-foreground">
            Dernière proposition par adresse, hors offres écartées. Écarts calculés par rapport au prix le
            plus élevé. Vérifiez le financement, les délais et les réserves avant toute décision.
          </p>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            <label>
              Prix minimum (€)
              <Input
                type="number"
                min={0}
                step="0.01"
                value={floor}
                onChange={(e) => setFloor(e.target.value)}
              />
            </label>
            <label>
              Délai maximum (jours)
              <Input type="number" min={1} max={730} value={days} onChange={(e) => setDays(e.target.value)} />
            </label>
            <label>
              Financement souhaité
              <select className={select} value={funds} onChange={(e) => setFunds(e.target.value)}>
                <option value="">Tous</option>
                {["Fonds propres", "Emprunt", "Mixte"].map((label) => (
                  <option key={label}>{label}</option>
                ))}
              </select>
            </label>
            <label>
              Ordre de comparaison
              <select className={select} value={priority} onChange={(e) => setPriority(e.target.value)}>
                <option value="price">Prix décroissant</option>
                <option value="speed">Délai le plus court</option>
                <option value="targets">Moins d’écarts aux critères</option>
              </select>
            </label>
          </div>
          {!!invalid && (
            <p role="alert">
              Vérifiez le prix et indiquez un délai entier entre 1 et 730 jours ou laissez ce champ vide.
            </p>
          )}
          {targeted && (
            <p role="status">
              {acquisitions.filter((b) => !b.gaps.length).length} / {acquisitions.length} offres respectent
              les critères saisis. Les conditions suspensives restent à examiner.
            </p>
          )}
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {acquisitions.map(
              (b) =>
                b.kind === "ACQUISITION" && (
                  <article key={b.id} className="min-w-0 space-y-1 rounded-lg border bg-background p-3">
                    <p className="break-all text-xs">{b.email}</p>
                    <p className="text-lg font-semibold tabular-nums">{eur(b.amount)}</p>
                    <p className="text-xs font-medium text-primary">
                      {b.difference
                        ? eur(b.difference) +
                          " de moins (" +
                          b.discount.toLocaleString("fr-FR", { maximumFractionDigits: 2 }) +
                          " %)"
                        : "Prix le plus élevé"}
                    </p>
                    <p>
                      {b.financing} · {b.closingDays ? b.closingDays + " jours" : "Délai non précisé"}
                    </p>
                    {targeted && <p className="font-medium">{b.gaps.join(" · ") || "Critères respectés"}</p>}
                    <p className="text-xs font-medium">Conditions suspensives et réserves</p>
                    {!!b.topics.length && (
                      <p className="text-xs">Mentions à relire · {b.topics.join(" · ")}</p>
                    )}
                    <p className="whitespace-pre-line break-words text-xs text-muted-foreground">
                      {b.conditions || "Aucune réserve renseignée"}
                    </p>
                  </article>
                ),
            )}
          </div>
        </div>
      )}
      {!shown.length ? (
        <p>Aucune proposition reçue.</p>
      ) : (
        <>
          <label>
            <input type="checkbox" checked={latest} onChange={(e) => setLatest(e.target.checked)} /> Dernière
            proposition par adresse et par type
          </label>
          <p className="text-xs text-muted-foreground">
            Le suivi reste interne. Les mensualités supposent un prêt amortissable à taux fixe hors frais et
            assurance.
          </p>
          {data.truncated && (
            <p role="status">Affichage et export limités aux 500 propositions les plus récentes.</p>
          )}
          <div className="overflow-auto">
            <table className="w-full text-left text-xs [&_td]:p-2 [&_th]:p-2">
              <thead className="bg-muted">
                <tr>
                  <th>Participant</th>
                  <th>Montant</th>
                  <th>Financement</th>
                  <th>Conditions</th>
                  <th>Suivi interne</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {shown.map((b) => (
                  <tr key={b.id}>
                    <td>
                      {b.email}
                      <br />
                      {date(b.createdAt)} · v{b.revision}
                    </td>
                    <td className="whitespace-nowrap font-medium">{eur(b.amount)}</td>
                    <td>
                      {b.kind === "ACQUISITION" ? (
                        "Achat · " + b.financing + (b.closingDays ? " · " + b.closingDays + " jours" : "")
                      ) : (
                        <>
                          {b.rate} % sur {b.months} mois
                          <br />
                          {eur(payment(b))}/mois · {eur(b.fees)} de frais
                        </>
                      )}
                    </td>
                    <td className="min-w-40 whitespace-pre-line break-all">{b.conditions || "—"}</td>
                    <td>
                      <select
                        disabled={data.archived}
                        className={select}
                        aria-label={"Suivi de la proposition " + b.id}
                        value={b.status}
                        onChange={(e) =>
                          void run({
                            action: "review",
                            before: b.status,
                            bidId: b.id,
                            status: e.target.value as Bid["status"],
                          })
                        }
                      >
                        {Object.entries(bidLabels).map(([v, label]) => (
                          <option key={v} value={v}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
function Preparation({ data, run }: Controls) {
  const [selected, set] = useState(data.buildingIds);
  const [search, filter] = useState("");
  const shown = data.buildings.filter((b) =>
    (b.name + " " + b.city).toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  return (
    <form
      className={panel}
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        void run({
          action: "prepare",
          revision: data.revision,
          buildings: selected,
          bank: form.has("debt"),
          mode: form.get("mode") as InvestmentState["mode"],
        });
      }}
    >
      <h3 className="font-semibold">Préparer le portefeuille · {selected.length} / 50 immeubles</h3>
      <Input
        aria-label="Filtrer les immeubles"
        placeholder="Rechercher un actif ou une ville"
        value={search}
        onChange={(e) => filter(e.target.value)}
      />
      <div className="max-h-48 divide-y overflow-auto">
        {!shown.length && <p>Aucun immeuble trouvé.</p>}
        {shown.map((b) => (
          <label className="flex items-center gap-2 py-2" key={b.id}>
            <input
              type="checkbox"
              checked={selected.includes(b.id)}
              disabled={selected.length >= 50 && !selected.includes(b.id)}
              onChange={(e) =>
                set(e.target.checked ? [...selected, b.id] : selected.filter((id) => id !== b.id))
              }
            />
            {b.name} · {b.city}
          </label>
        ))}
      </div>
      <div className="grid items-center gap-3 sm:grid-cols-2">
        <label>
          Synchronisation du brouillon
          <select className={select} name="mode" defaultValue={data.mode}>
            <option value="MANUAL">Manuelle · figer les chiffres</option>
            <option value="ASSISTED">Assistée · signaler les écarts</option>
            <option value="AUTO">Automatique · actualiser les chiffres</option>
          </select>
        </label>
        <label>
          <input type="checkbox" name="debt" defaultChecked={!!data.draft?.debt} /> Dossier bancaire avec
          encours et échéances agrégés
        </label>
      </div>
      <p className="text-xs text-muted-foreground">
        La synchronisation intervient à l’ouverture ou à l’actualisation de ce volet. Les données publiées
        restent figées jusqu’à votre prochaine validation.
      </p>
      <Button disabled={!selected.length} size="sm">
        {data.draft ? "Recalculer le brouillon" : "Générer le brouillon"}
      </Button>
    </form>
  );
}
function Publication({ data, run }: Controls) {
  const confirm = useConfirm();
  const [chosen, setChosen] = useState<"CLOSED" | "FINANCING" | "ACQUISITION">("CLOSED");
  const [stage, setStage] = useState(data.published?.stage ?? 1);
  async function submit(form: FormData) {
    const audience = form.getAll("invite").map(String);
    if (!audience.length) return;
    const deadline = chosen === "CLOSED" ? null : new Date(String(form.get("deadline"))).toISOString();
    if (
      await confirm({
        title: "Publier les chiffres pour " + audience.length + " invitation(s) ?",
        description: (
          <div>
            Cette publication remplace le dossier et la liste de diffusion précédents.{" "}
            {data.draft?.debt ? "Les encours et échéances sont inclus." : ""}
            <p>Destinataires retenus</p>
            {data.contacts
              .filter((c) => audience.includes(c.id))
              .map((c) => (
                <span className="block" key={c.id}>
                  {c.email}
                </span>
              ))}
          </div>
        ),
        confirmLabel: "Publier le dossier",
      })
    )
      await run({ action: "publish", revision: data.revision, stage, audience, deadline, offerType: chosen });
  }
  const [targets, setTargets] = useState<string[]>([]);
  return (
    <section className={panel}>
      <h3 className="font-semibold">Diffusion nominative et collecte d’offres</h3>
      {data.published && (
        <div className="space-y-2 rounded-lg bg-muted p-3">
          <details>
            <summary className="cursor-pointer">
              Publié le {date(data.published.issuedAt)} (Paris) · {data.published.contacts.length}{" "}
              invitation(s) · étape {data.published.stage}
            </summary>
            <div className="space-y-3 pt-2">
              <p>{data.published.contacts.map((c) => c.email).join(", ")}</p>
              <p>
                {data.deadline
                  ? (data.offerType === "FINANCING" ? "Financements" : "Acquisitions") +
                    " · échéance " +
                    date(data.deadline) +
                    " (Paris)"
                  : "Collecte fermée"}
              </p>
              <InvestmentSummary summary={data.published.summary} />
            </div>
          </details>
          <Button
            variant="outline"
            type="button"
            size="sm"
            onClick={() => void run({ action: "withdraw", revision: data.revision })}
          >
            Retirer la publication et fermer la collecte
          </Button>
        </div>
      )}
      {!data.active ? (
        <p>Activez la dataroom avant toute diffusion.</p>
      ) : !data.contacts.length ? (
        <p>Créez une invitation nominative active dans Accès.</p>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(new FormData(e.currentTarget));
          }}
        >
          <p className="text-xs text-muted-foreground">
            Ce tableau de chiffres est distinct des pièces de la GED. Seules les invitations cochées pourront
            le consulter et proposer une offre. Le lien général ne donne aucun accès.
          </p>
          <label className="block">
            Étape minimale
            <select
              className={select}
              value={stage}
              onChange={(e) => {
                setStage(Number(e.target.value));
                setTargets([]);
              }}
            >
              {stages.map((s, i) => (
                <option key={s} value={i + 1}>
                  {i + 1} · {s}
                </option>
              ))}
            </select>
          </label>
          <div className="max-h-48 divide-y overflow-auto">
            {data.contacts.map((c) => (
              <label className="flex items-center gap-2 py-2" key={c.id}>
                <input
                  type="checkbox"
                  name="invite"
                  value={c.id}
                  disabled={c.stage < stage || (targets.length >= 100 && !targets.includes(c.id))}
                  checked={targets.includes(c.id)}
                  onChange={(e) =>
                    setTargets(e.target.checked ? [...targets, c.id] : targets.filter((id) => id !== c.id))
                  }
                />
                <span className="break-all">
                  {c.email} · {c.group} · étape {c.stage}
                </span>
              </label>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>
              Collecte indicative
              <select
                className={select}
                value={chosen}
                onChange={(e) => setChosen(e.target.value as typeof chosen)}
              >
                <option value="CLOSED">Aucune offre</option>
                <option value="ACQUISITION">Offres d’acquisition</option>
                <option value="FINANCING">Offres de financement</option>
              </select>
            </label>
            {chosen !== "CLOSED" && (
              <label>
                Date limite (heure de votre navigateur)
                <Input required type="datetime-local" name="deadline" />
              </label>
            )}
          </div>
          {chosen !== "CLOSED" && data.expiresAt && (
            <p className="text-xs">Fixez une date future au plus tard le {date(data.expiresAt)} (Paris).</p>
          )}
          <Button size="sm" disabled={!targets.length || data.syncBlocked}>
            Publier pour {targets.length} invitation(s)
          </Button>
        </form>
      )}
    </section>
  );
}
function Files({ data, run }: Controls) {
  const [selected, set] = useState<string[]>([]);
  const visible = data.files.slice(0, 100);
  return (
    <section className={panel}>
      <details>
        <summary className="cursor-pointer font-semibold">Pièces GED proposées · {data.files.length}</summary>
        <p className="my-3 text-xs">
          Pièces rattachées aux immeubles, lots et baux, hors fichiers bancaires et pièces déjà présentes.
          Ajout masqué par lots de 100. Vérifiez le contenu avant toute publication depuis Documents.
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() =>
            set(
              data.files
                .filter((f) => !f.expired)
                .slice(0, 100)
                .map((f) => f.id),
            )
          }
        >
          Cocher jusqu’à {visible.length} pièces non expirées
        </Button>
        <div className="my-3 max-h-56 divide-y overflow-auto">
          {data.files.map((f) => (
            <label className="flex items-center gap-2 py-2" key={f.id}>
              <input
                type="checkbox"
                disabled={f.expired || (selected.length >= 100 && !selected.includes(f.id))}
                checked={selected.includes(f.id)}
                onChange={(e) =>
                  set(e.target.checked ? [...selected, f.id] : selected.filter((id) => id !== f.id))
                }
              />
              <span className="break-all">
                {f.section} / {f.name} {f.expired ? "· Expirée" : ""}
              </span>
            </label>
          ))}
        </div>
        <Button
          size="sm"
          disabled={!selected.length}
          type="button"
          onClick={() => void run({ action: "import", revision: data.revision, documents: selected })}
        >
          Ajouter {selected.length} pièces masquées
        </Button>
      </details>
    </section>
  );
}

export function InvestmentDesk(props: Props) {
  return <Desk key={props.societyId + ":" + props.dataroomId} {...props} />;
}
function Desk({ societyId, dataroomId, brochure }: Props) {
  const [data, setData] = useState<InvestmentState>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let alive = true;
    investmentDesk(societyId, dataroomId, { action: "open" })
      .then((d) => {
        if (alive) setData(d);
      })
      .catch(() => {
        if (alive)
          setError(
            "Espace réservé aux administrateurs Enterprise disposant des droits financiers. Vérifiez également vos accès et la taille du portefeuille.",
          );
      })
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [societyId, dataroomId]);
  async function run(cmd: DeskCommand) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const fresh = await investmentDesk(societyId, dataroomId, cmd);
      setData(fresh);
      setNotice(
        {
          open: "Dossier actualisé.",
          prepare: "Brouillon enregistré.",
          withdraw: "Diffusion retirée.",
          publish: "Diffusion mise à jour.",
          review: "Suivi enregistré.",
          import: "Pièces ajoutées en mode masqué.",
        }[cmd.action],
      );
    } catch {
      setError(
        "Opération non confirmée. Actualisez ce volet et vérifiez les droits, la sélection et la date limite avant de réessayer.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Investissement et financement</h2>
        <Button size="sm" variant="outline" type="button" onClick={() => void run({ action: "open" })}>
          {busy ? "Actualisation…" : "Actualiser"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {data && (
        <>
          {data.syncBlocked && (
            <p role="alert">
              Actualisation impossible. Vérifiez le périmètre et les données de vos immeubles, puis recalculez
              le brouillon. Vous pouvez retirer la publication actuelle.
            </p>
          )}
          {data.tooManyFiles && (
            <p role="alert">
              Trop de pièces pour la sélection automatique. Retenez moins d’immeubles ou utilisez le sélecteur
              dans Documents.
            </p>
          )}
          {data.changed && (
            <p className="rounded-lg bg-muted p-3 text-sm">
              {data.mode === "AUTO"
                ? "Le brouillon a été actualisé. Contrôlez les nouveaux chiffres avant publication."
                : "Les données de MyGestia ont évolué. Recalculez le brouillon pour les prendre en compte."}
            </p>
          )}
          {!data.archived && <Preparation key={data.revision} data={data} run={run} />}
          {data.draft && (
            <>
              <section className={panel}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold">Brouillon interne</h3>
                  <Button
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => void pdf(data.draft!).catch(() => setError("Export PDF indisponible."))}
                  >
                    Télécharger le dossier PDF
                  </Button>
                </div>
                <InvestmentSummary summary={data.draft} />
                <details>
                  <summary className="mb-3 cursor-pointer text-sm font-medium">
                    Simuler un investissement
                  </summary>
                  <PrivateSimulation key={data.draft.at} summary={data.draft} />
                </details>
              </section>
              {!data.archived && (
                <Files key={data.revision + "-" + data.files.length} data={data} run={run} />
              )}
              <Publication key={data.revision} data={data} run={run} />
            </>
          )}
          {brochure && data.published && (
            <section className={panel}>
              <h3 className="font-semibold">Présentation commerciale</h3>
              <p>
                Cette présentation reprend la synthèse publiée le {date(data.published.issuedAt)}, avec la
                couleur du dossier, le nom de la société, son logo PNG ou JPEG si disponible et le contact
                configuré. Vérifiez les données avant toute diffusion externe.
              </p>
              <Button
                size="sm"
                type="button"
                variant="outline"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const { summary, ...identity } = await publishedBrochure(
                      societyId,
                      dataroomId,
                      data.revision,
                    );
                    await pdf(summary, { ...brochure, ...identity });
                  } catch {
                    setError("Présentation indisponible. Actualisez le dossier.");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Télécharger la présentation PDF
              </Button>
            </section>
          )}
          <Bids data={data} run={run} />
        </>
      )}
    </fieldset>
  );
}

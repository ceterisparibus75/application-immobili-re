"use client";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { inspectVision, inspectPage, publishVision, saveVisionRules } from "@/actions/dataroom-vision";
import { labels, modes, stages, type Rules, type Grant, type Mode, type Mask } from "@/lib/dataroom-vision";
type Props = { societyId: string; dataroomId: string };
type Data = Awaited<ReturnType<typeof inspectVision>>;
type Piece = Data["pieces"][number];
const field = "rounded-md border bg-background px-2 py-1.5 text-sm min-w-0 max-w-full";
const topic = "text-sm font-semibold";
const stageOptions = stages.map((s, i) => (
  <option key={s} value={i + 1}>
    {i + 1}. {s}
  </option>
));
const modeOptions = modes.map((m) => (
  <option value={m} key={m}>
    {labels[m]}
  </option>
));

export function DataroomVision(props: Props) {
  const { societyId, dataroomId } = props;
  const [data, setData] = useState<Data>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [invite, setInvite] = useState("");
  async function load(task?: () => Promise<void>, visitor = invite) {
    setNotice("");
    setBusy(true);
    try {
      if (task) await task();
      setData(await inspectVision(societyId, dataroomId, visitor));
      setInvite(visitor);
      if (task) setNotice("Enregistrement effectué. L’aperçu des droits est à jour.");
    } catch {
      setNotice(
        "Opération non confirmée. Rechargez, vérifiez votre abonnement Business et les droits de la société.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-4 rounded-xl border p-4 bg-card text-sm">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h3 className="flex items-center gap-2 font-semibold">
            <ShieldCheck className="size-5 text-emerald-700" />
            Protection des pièces
          </h3>
          <p className="text-muted-foreground mt-1">Versions, masquage et ouverture progressive par invité</p>
        </div>
        <Button variant="outline" type="button" disabled={busy} onClick={() => load()}>
          {busy ? "Chargement…" : data ? "Actualiser" : "Ouvrir les contrôles"}
        </Button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {data && (
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <RulesPanel
            key={data.rules.revision}
            data={data}
            save={(rules) => load(() => saveVisionRules(societyId, dataroomId, rules))}
          />
          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer font-medium">Simuler les droits enregistrés</summary>
            <p className="my-2 text-muted-foreground">
              Après admission dans le dossier, hors expiration ou suspension du partage.
            </p>
            <select
              aria-label="Voir comme"
              className={field}
              value={invite}
              onChange={(e) => load(undefined, e.target.value)}
            >
              <option value="">Lien général{data.publicClosed ? " · suspendu" : ""}</option>
              {data.invitations.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.email}
                </option>
              ))}
            </select>
            <ul className="mt-2 max-h-64 overflow-auto divide-y">
              {data.preview.map((x) => (
                <li key={x.id} className="flex justify-between gap-2 py-2">
                  <span className="truncate">{x.name}</span>
                  <span className="shrink-0">{x.mode}</span>
                </li>
              ))}
            </ul>
            {!data.preview.length && <p className="mt-2">Aucune pièce visible pour cet accès.</p>}
          </details>
          <VersionPanel
            {...props}
            data={data}
            publish={(input) => load(() => publishVision(societyId, dataroomId, input))}
          />
        </fieldset>
      )}
    </section>
  );
}

function RulesPanel({ data, save }: { data: Data; save: (r: Rules) => void }) {
  const [rules, setRules] = useState(data.rules);
  const [audience, setAudience] = useState("public:");
  const [a, ...rest] = audience.split(":");
  const target = rest.join(":");
  const stage = rules.stages.find((x) => x.invite === target)?.stage ?? 1;
  const folders = [
    ...new Set([
      "",
      ...data.pieces.flatMap((p) => p.section.split("/").map((_, i, arr) => arr.slice(0, i + 1).join("/"))),
    ]),
  ].sort();
  function select(scope: Grant["scope"], key: string, title: string) {
    const matches = (g: Grant) => g.scope === scope && g.key === key && g.audience === a && g.target === target;
    return (
      <select
        aria-label={"Droit pour " + title}
        className={field}
        value={rules.grants.find(matches)?.mode ?? ""}
        onChange={(e) => {
          const grants = rules.grants.filter((g) => !matches(g));
          if (e.target.value)
            grants.push({ scope, key, audience: a as Grant["audience"], target, mode: e.target.value as Mode });
          setRules({ ...rules, grants });
        }}
      >
        <option value="">Hériter</option>
        {modeOptions}
      </select>
    );
  }
  return (
    <details className="rounded-lg border p-3" open>
      <summary className="cursor-pointer font-medium">Matrice des droits et étapes</summary>
      <div className="mt-3 space-y-3">
        <label className="flex gap-2 items-start">
          <input
            type="checkbox"
            className="mt-1"
            checked={rules.review}
            onChange={(e) => setRules({ ...rules, review: e.target.checked })}
          />
          <span>
            Exiger une validation de version pour chaque pièce. Les pièces non validées deviennent invisibles
            immédiatement à l’enregistrement.
          </span>
        </label>
        {data.rules.review && !rules.review && (
          <p className="text-amber-700">
            Les pièces publiées sans validation redeviendront accessibles selon les droits historiques.
          </p>
        )}
        <div className="flex gap-2 flex-wrap">
          <select
            className={field}
            aria-label="Destinataire des droits"
            value={audience}
            onChange={(e) => setAudience(e.target.value)}
          >
            <option value="public:">Lien général</option>
            <optgroup label="Groupes">
              {data.groups.map((g) => (
                <option key={g.id} value={"group:" + g.id}>
                  {g.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="Invités">
              {data.invitations.map((i) => (
                <option key={i.id} value={"invite:" + i.id}>
                  {i.email}
                </option>
              ))}
            </optgroup>
          </select>
          {a === "invite" && (
            <select
              aria-label="Étape autorisée"
              className={field}
              value={stage}
              onChange={(e) =>
                setRules({
                  ...rules,
                  stages: [
                    ...rules.stages.filter((s) => s.invite !== target),
                    { invite: target, stage: Number(e.target.value) },
                  ],
                })
              }
            >
              {stageOptions}
            </select>
          )}
        </div>
        <p className="text-muted-foreground">
          La pièce prime sur le dossier. À portée égale, l’invité prime sur le groupe. Une pièce masquée ou
          réservée à un autre groupe reste inaccessible. Les plafonds de téléchargement restent applicables.
        </p>
        <div className="max-h-72 overflow-auto border rounded-md divide-y">
          {folders.map((f) => (
            <div key={f} className="flex flex-wrap justify-between items-center p-2 gap-1 bg-muted/50 font-medium">
              <span className="break-all">{f || "Tous les dossiers"}</span>
              {select("folder", f, f || "tous les dossiers")}
            </div>
          ))}
          {data.pieces.map((p) => (
            <div key={p.id} className="flex flex-wrap justify-between items-center gap-1 p-2">
              <span className="break-all">
                {p.section && p.section + " / "}
                {p.name}
                {p.hidden ? " · masquée" : ""}
              </span>
              {select("piece", p.id, p.name)}
            </div>
          ))}
        </div>
        <Button disabled={rules === data.rules} type="button" onClick={() => save(rules)}>
          Appliquer les droits
        </Button>
      </div>
    </details>
  );
}

function VersionPanel({ data, publish, ...props }: Props & { data: Data; publish: (input: unknown) => void }) {
  const [selected, setSelected] = useState("");
  const item = data.pieces.find((d) => d.id === selected);
  return (
    <div className="space-y-3">
      <h4 className={topic}>Vérifier et publier une version</h4>
      <p className="text-muted-foreground">
        PDF, JPEG ou PNG jusqu’à 15 Mo. Les masques imposent la lecture page par page, sans livraison du fichier
        source.
      </p>
      <select
        className={field}
        value={selected}
        aria-label="Pièce à contrôler"
        onChange={(e) => setSelected(e.target.value)}
      >
        <option value="">Choisir une pièce…</option>
        {data.pieces.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name} · {p.publication ? "v" + p.publication.versionNumber + " validée" : "à contrôler"}
            {p.publication && p.versions[0]?.number > p.publication.versionNumber
              ? " · version plus récente disponible"
              : ""}
          </option>
        ))}
      </select>
      {item && (
        <Versions
          key={item.id + ":" + item.publication?.revision}
          item={item}
          publish={publish}
          {...props}
          rulesRevision={data.rules.revision}
        />
      )}
    </div>
  );
}

type Editor = Props & { item: Piece; publish: (input: unknown) => void; rulesRevision: string };
function Versions({ item, ...props }: Editor) {
  const [id, setId] = useState(item.publication?.versionId ?? item.versions[0]?.id);
  const version = item.versions.find((v) => v.id === id);
  return (
    <div className="space-y-3">
      <select aria-label="Version à publier" className={field} value={id} onChange={(e) => setId(e.target.value)}>
        {!version && <option value={id}>Version indisponible</option>}
        {item.versions.map((v) => (
          <option key={v.id} value={v.id}>
            v{v.number} · {v.name}
            {v.id === item.publication?.versionId ? " · validée" : ""}
          </option>
        ))}
      </select>
      {version?.renderable ? (
        <EditorPanel key={id} item={item} version={version} {...props} />
      ) : (
        <p>Version indisponible pour la visionneuse.</p>
      )}
    </div>
  );
}
function EditorPanel({
  item,
  version,
  societyId,
  dataroomId,
  publish,
  rulesRevision,
}: Editor & { version: Piece["versions"][number] }) {
  const current = item.publication?.versionId === version.id ? item.publication : null;
  const [title, setTitle] = useState(current?.title ?? version.name);
  const [masks, setMasks] = useState<Mask[]>(current?.masks ?? []);
  const [stage, setStage] = useState(item.publication?.stage ?? 1);
  const [mode, setMode] = useState<Mode>(current?.mode ?? "PAGE");
  const [page, setPage] = useState(1);
  const [view, setView] = useState<Awaited<ReturnType<typeof inspectPage>>>();
  const [error, setError] = useState(false);
  const [checked, setChecked] = useState(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const digest = useRef<string | null>(current?.digest ?? null);
  useEffect(() => {
    let stale = false;
    inspectPage(societyId, dataroomId, item.id, version.id, page)
      .then((result) => {
        if (stale) return;
        if (digest.current && digest.current !== result.digest) {
          setError(true);
          return;
        }
        digest.current = result.digest;
        setView(result);
      })
      .catch(() => {
        if (!stale) setError(true);
      });
    return () => {
      stale = true;
    };
  }, [societyId, dataroomId, item.id, version.id, page]);
  function move(p: number) {
    setView(undefined);
    setError(false);
    start.current = null;
    setPage(p);
  }
  function point(e: PointerEvent<HTMLDivElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const clip = (v: number) => Math.max(0, Math.min(1, v));
    return { x: clip((e.clientX - r.left) / r.width), y: clip((e.clientY - r.top) / r.height) };
  }
  function finish(e: PointerEvent<HTMLDivElement>) {
    const end = point(e),
      from = start.current;
    start.current = null;
    if (!from || masks.length >= 300) return;
    const w = Math.abs(end.x - from.x),
      h = Math.abs(end.y - from.y);
    if (w < 0.002 || h < 0.002) return;
    setMasks([...masks, { page, x: Math.min(from.x, end.x), y: Math.min(from.y, end.y), w, h }]);
    setChecked(false);
  }
  return (
    <div className="space-y-3">
      {item.publication && !current && (
        <p className="text-amber-700">
          Changer de version remplace tous les masques précédents. Contrôlez à nouveau chaque page.
        </p>
      )}
      {error ? (
        <p role="alert">Impossible d’afficher cette version. Rechargez les contrôles.</p>
      ) : !view ? (
        <p role="status">Rendu de la page…</p>
      ) : (
        <>
          {view.warnings.length > 0 && (
            <ul className="bg-amber-50 text-amber-900 p-3 rounded-lg">
              {view.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          <div className="flex gap-2 flex-wrap items-center">
            <Button size="sm" type="button" variant="outline" disabled={page <= 1} onClick={() => move(page - 1)}>
              Précédente
            </Button>
            <span>
              Page {page} / {view.total}
            </span>
            <Button
              size="sm"
              type="button"
              variant="outline"
              disabled={page >= view.total}
              onClick={() => move(page + 1)}
            >
              Suivante
            </Button>
            <Button
              size="sm"
              type="button"
              variant="ghost"
              disabled={!masks.length}
              onClick={() => {
                const last = masks.at(-1)!;
                setMasks(masks.slice(0, -1));
                setChecked(false);
                if (last.page !== page) move(last.page);
              }}
            >
              Annuler le dernier masque ({masks.length})
            </Button>
          </div>
          <p>Tracez un rectangle sur les informations à masquer. Gardez une marge et vérifiez le résultat.</p>
          <div className="overflow-auto max-h-[60vh] rounded border bg-muted p-2">
            <div
              className="relative max-w-3xl mx-auto touch-none cursor-crosshair select-none"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                start.current = point(e);
              }}
              onPointerCancel={() => {
                start.current = null;
              }}
              onPointerUp={finish}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- image de contrôle à usage privé */}
              <img
                draggable={false}
                src={view.image}
                className="block w-full"
                alt={"Version " + version.number + " page " + page}
              />
              {masks
                .filter((m) => m.page === page)
                .map((m, i) => (
                  <span
                    key={i}
                    style={{
                      left: m.x * 100 + "%",
                      top: m.y * 100 + "%",
                      width: m.w * 100 + "%",
                      height: m.h * 100 + "%",
                    }}
                    className="absolute bg-black pointer-events-none"
                  />
                ))}
            </div>
          </div>
          <div className="flex gap-2 flex-wrap items-center">
            <label>
              Titre public{" "}
              <input
                className={field}
                maxLength={255}
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setChecked(false);
                }}
              />
            </label>
            <label>
              Étape minimale{" "}
              <select
                className={field}
                value={stage}
                onChange={(e) => {
                  setStage(Number(e.target.value));
                  setChecked(false);
                }}
              >
                {stageOptions}
              </select>
            </label>
            <select
              aria-label="Accès maximal"
              className={field}
              value={masks.length && mode === "DOWNLOAD" ? "PAGE" : mode}
              onChange={(e) => {
                setMode(e.target.value as Mode);
                setChecked(false);
              }}
            >
              {masks.length ? modeOptions.slice(0, -1) : modeOptions}
            </select>
          </div>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={checked}
              className="mt-1"
              onChange={(e) => setChecked(e.target.checked)}
            />
            J’ai vérifié toutes les pages, les masques, le titre et les droits de diffusion. La publication
            remplace immédiatement la version partagée.
          </label>
          <Button
            type="button"
            disabled={!checked || !title.trim()}
            onClick={() =>
              publish({
                id: item.id,
                versionId: version.id,
                versionNumber: version.number,
                digest: view.digest,
                title,
                masks,
                stage,
                mode,
                checked,
                previousRevision: item.publication?.revision ?? "",
                rulesRevision,
              })
            }
          >
            Publier la version {version.number}
          </Button>
        </>
      )}
    </div>
  );
}

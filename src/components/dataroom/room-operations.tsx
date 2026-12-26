"use client";
import { CommercialDashboard } from "./dataroom-commercial";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { saveWorkspace, participantReport } from "@/actions/dataroom-workspace";
import { readWorkspace, dueTasks, participantProgress, type Presentation } from "@/lib/dataroom-workspace";
import { exportIndex } from "@/lib/dataroom-preparation";
import type { DataroomFull } from "@/app/(app)/dataroom/_components/dataroom-detail";
import type { RoomTier } from "@/lib/dataroom-plans";

type Props = { societyId: string; room: DataroomFull; tier: RoomTier };
function saveCsv(rows: string[][]) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([exportIndex(rows)], { type: "text/csv;charset=utf-8" }));
  a.download = "activite-interne.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
export function RoomOperations({ room, societyId, tier }: Props) {
  const [cfg, set] = useState(() => readWorkspace(room.workspace));
  const [style, change] = useState<Presentation>(cfg.presentation);
  const [report, setReport] = useState<Awaited<ReturnType<typeof participantReport>>>();
  const [pending, start] = useTransition();
  const [query, filter] = useState("");
  const files = new Map(room.documents.map((x) => [x.document.id, x.document.fileName]));
  const tasks = dueTasks(cfg.comments, new Date());
  function update(data: unknown, form?: HTMLFormElement) {
    start(async () => {
      try {
        const next = await saveWorkspace(societyId, room.id, cfg.revision, data);
        set(next);
        form?.reset();
        toast.success("Dossier mis à jour");
      } catch {
        toast.error("Enregistrement refusé. Vérifiez vos droits et actualisez le dossier.");
      }
    });
  }
  function load() {
    start(async () => {
      try {
        setReport(await participantReport(societyId, room.id));
      } catch {
        setReport(undefined);
        toast.error("Rapport indisponible");
      }
    });
  }
  return (
    <section className="space-y-5 text-sm">
      <div className="rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Activité des invités</h2>
          <Button size="sm" onClick={load} disabled={pending}>
            {report ? "Actualiser" : "Comparer les participants"}
          </Button>
        </div>
        <p className="my-2 text-muted-foreground">
          Les ouvertures et téléchargements indiquent des demandes de fichiers. Le temps actif est estimé
          uniquement avec l’accord de l’invité.
        </p>
        {report && (
          <>
            {report.truncated && <p>500 dernières invitations uniquement.</p>}
            <CommercialDashboard
              offers={report.offers}
              truncated={report.truncated}
              rows={report.rows}
              rules={cfg.followUps}
              update={update}
              pending={pending}
            />
            <div className="flex gap-2">
              <Input
                value={query}
                onChange={(e) => filter(e.target.value)}
                placeholder="Filtrer par adresse ou groupe"
                aria-label="Filtrer les invités"
              />
              <Button
                variant="outline"
                onClick={() =>
                  saveCsv([
                    ["Invité", "Groupe", "Document", "Action", "Nombre", "Dernière demande UTC"],
                    ...report.rows.flatMap((r) =>
                      r.history.map((h) => [
                        r.email,
                        r.group,
                        h.file,
                        h.kind,
                        String(h.count),
                        h.date?.toISOString() ?? "",
                      ]),
                    ),
                  ])
                }
              >
                CSV interne
              </Button>
            </div>
            {!report.rows.length && <p className="mt-4">Aucune invitation nominative.</p>}
            {report.rows
              .filter((r) => (r.email + " " + r.group).toLowerCase().includes(query.toLowerCase()))
              .sort((a, b) => b.seen - a.seen)
              .map((r) => (
                <details key={r.id} className="border-b py-4">
                  <summary className="cursor-pointer">
                    <strong>{r.email}</strong> · {r.group} ·{" "}
                    {!r.active
                      ? "Accès terminé"
                      : r.opened
                        ? "Dernier accès le " + r.opened.toLocaleDateString("fr-FR")
                        : "Invitation non ouverte"}
                    <span className="mt-2 flex flex-wrap items-center gap-3">
                      <progress
                        className="h-2 w-32 accent-primary"
                        value={participantProgress(r.total, r.seen)}
                        max={100}
                      />
                      {r.seen} / {r.total} pièces demandées · {r.actions} événements ·{" "}
                      {r.seconds ? Math.round(r.seconds / 60) + " min estimées" : "Durée inconnue"}
                    </span>
                  </summary>
                  <ul className="mt-2 space-y-1">
                    {r.history.map((h) => (
                      <li key={h.file + h.kind + h.date?.getTime()}>
                        {h.file} · {h.kind} × {h.count} · {h.date?.toLocaleString("fr-FR")}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2">Sans demande enregistrée · {r.unseen.join(", ") || "Aucune"}</p>
                </details>
              ))}
          </>
        )}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3 rounded-xl border bg-card p-5">
          <h2 className="text-lg font-semibold">Actions internes · {tasks.length}</h2>
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              update(
                { kind: "comment", ...Object.fromEntries(new FormData(e.currentTarget)) },
                e.currentTarget,
              );
            }}
          >
            <select
              name="documentId"
              required
              className="w-full rounded-md border p-2"
              aria-label="Document concerné"
            >
              <option value="">Choisir une pièce</option>
              {[...files].map(([id, title]) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
            <textarea
              className="w-full rounded-md border p-2"
              name="body"
              aria-label="Consigne interne"
              required
              maxLength={1500}
              placeholder="Contrôle ou commentaire à partager avec l’équipe"
            />
            <div className="flex flex-wrap gap-2">
              <Input
                name="owner"
                aria-label="Responsable"
                placeholder="Responsable"
                maxLength={100}
                className="flex-1"
              />
              <Input className="w-auto" name="due" aria-label="Échéance" type="date" />
            </div>
            <Button disabled={pending || !files.size} size="sm">
              Ajouter une action
            </Button>
          </form>
          {cfg.comments
            .slice()
            .sort(
              (a, b) => Number(a.done) - Number(b.done) || (a.due || "9999").localeCompare(b.due || "9999"),
            )
            .map((c) => (
              <article key={c.id} className="border-t pt-3">
                <p className="text-muted-foreground">
                  {files.get(c.documentId) ?? "Pièce retirée"} · {c.owner || "Équipe"} {c.due}{" "}
                  {tasks.some((x) => x.late && x.body === c.body) && !c.done ? "· En retard" : ""}
                </p>
                <label className="flex items-start gap-2 break-all">
                  <input
                    disabled={pending}
                    className="mt-1"
                    type="checkbox"
                    checked={c.done}
                    onChange={() => update({ kind: "toggle", id: c.id })}
                  />
                  <span className={c.done ? "line-through" : ""}>{c.body}</span>
                </label>
              </article>
            ))}
        </div>
        <div className="space-y-4 rounded-xl border bg-card p-5">
          <h2 className="text-lg font-semibold">Espace visiteur</h2>
          <label className="block">
            <input
              type="checkbox"
              checked={style.tracking}
              onChange={(e) => change({ ...style, tracking: e.target.checked })}
            />{" "}
            Proposer le suivi du temps actif aux invités
          </label>
          {tier === "ENTERPRISE" ? (
            <>
              <label className="block">
                <input
                  type="checkbox"
                  checked={style.enabledAI}
                  onChange={(e) => change({ ...style, enabledAI: e.target.checked })}
                />{" "}
                Autoriser les questions IA sur les PDF téléchargeables
              </label>
              <p className="text-xs text-muted-foreground">
                Chaque requête utilise le quota IA de la société. Les extraits sont transmis au fournisseur
                IA. Les versions masquées sont exclues.
              </p>
              <label>
                Langue initiale du portail{" "}
                <select
                  className="rounded border p-2"
                  value={style.language}
                  onChange={(e) => change({ ...style, language: e.target.value === "en" ? "en" : "fr" })}
                >
                  <option value="fr">Français</option>
                  <option value="en">English</option>
                </select>
              </label>
              <Input
                aria-label="Titre anglais"
                placeholder="Welcome title"
                value={style.heading}
                maxLength={120}
                onChange={(e) => change({ ...style, heading: e.target.value })}
              />
              <textarea
                className="w-full rounded border p-2"
                aria-label="Message anglais"
                placeholder="English welcome message"
                value={style.intro}
                maxLength={800}
                onChange={(e) => change({ ...style, intro: e.target.value })}
              />
              <Input
                type="email"
                placeholder="Courriel de contact public"
                aria-label="Courriel de contact public"
                value={style.contact}
                onChange={(e) => change({ ...style, contact: e.target.value })}
              />
              <label className="block">
                Couverture publique · JPEG, PNG ou WebP, 130 Ko maximum
                <Input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    if (file.size > 130000) return void toast.error("Image trop volumineuse");
                    const reader = new FileReader();
                    reader.onload = () => change((x) => ({ ...x, cover: String(reader.result) }));
                    reader.readAsDataURL(file);
                  }}
                />
              </label>
              {style.cover && (
                <Button size="sm" variant="outline" onClick={() => change({ ...style, cover: "" })}>
                  Retirer la couverture
                </Button>
              )}
              <p className="text-xs text-muted-foreground">
                Le contact et la couverture sont visibles avant identification. Le logo et les textes français
                se règlent dans Accès.
              </p>
            </>
          ) : (
            <p>La personnalisation bilingue et l’IA visiteur nécessitent Enterprise.</p>
          )}
          <Button disabled={pending} onClick={() => update({ kind: "settings", value: style })}>
            Enregistrer les préférences
          </Button>
        </div>
      </div>
    </section>
  );
}

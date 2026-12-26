"use client";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { roomActivity } from "@/actions/dataroom-preparation";
import { manageInvitation, saveRoomGroup } from "@/actions/dataroom-invitations";
import { externalGroups, canList, invitationActive } from "@/lib/dataroom-policy";
import type { DataroomFull } from "./dataroom-detail";
import { roomCategory, roomIndex } from "@/lib/dataroom-index";
import { PERMISSION_LABELS, getDataroomTemplate, type DataroomGroupPreset } from "@/lib/dataroom-templates";

export function Invitations({
  room,
  societyId,
  report = false,
}: {
  room: DataroomFull;
  societyId: string;
  report?: boolean;
}) {
  const [activity, setActivity] = useState<Awaited<ReturnType<typeof roomActivity>> | null>(null);
  const groups = externalGroups(room);
  const editable = (
    Array.isArray(room.groups) ? (room.groups as DataroomGroupPreset[]) : getDataroomTemplate(room.templateKey).groups
  ).filter((g) => g.permission !== "MANAGE");
  const [groupName, setGroupName] = useState("");
  const saveGroup = (permission: string, current?: DataroomGroupPreset) =>
    start(async () => {
      try {
        const error = await saveRoomGroup(societyId, room.id, {
          id: current?.id,
          name: current?.name ?? groupName,
          previous: current?.permission,
          permission,
        });
        if (error) {
          toast.error(error);
          return;
        }
        setGroupName("");
        toast.success("Groupe enregistré");
      } catch {
        toast.error("Groupe non enregistré");
      }
    });
  const [groupId, choose] = useState(groups[0]?.id ?? "");
  const [email, setEmail] = useState("");
  const [expires, setExpires] = useState("");
  const [reminders, setReminders] = useState(false);
  const [pending, start] = useTransition();
  const group = groups.find((g) => g.id === groupId) ?? groups[0];
  const preview = roomIndex(
    room.documents.filter((d) => canList(d, group?.id)),
    (d) => d.section || roomCategory(d.document.category),
  );
  const save = (input: Parameters<typeof manageInvitation>[2]) =>
    start(async () => {
      try {
        const error = await manageInvitation(societyId, room.id, input);
        if (error) {
          toast.error(error);
          return;
        }
        if (input.kind === "invite") setEmail("");
        toast.success(input.kind === "invite" ? "Invitation envoyée" : "Modification enregistrée");
      } catch {
        toast.error("Opération non confirmée. Actualisez le dossier.");
      }
    });
  return (
    <section className="space-y-4 rounded-xl border bg-card p-5 text-sm">
      <h2 className="text-lg font-semibold">{report ? "Activité des invités" : "Invitations nominatives"}</h2>
      {report && (
        <div className="space-y-2">
          <Button
            variant="outline"
            disabled={pending}
            onClick={() =>
              start(async () => {
                try {
                  setActivity(await roomActivity(societyId, room.id));
                } catch {
                  toast.error("Statistiques indisponibles");
                }
              })
            }
          >
            Demandes par pièce
          </Button>
          {activity && (
            <div className="max-h-72 overflow-auto">
              <p className="text-xs text-muted-foreground">
                Toutes les invitations nominatives. Les demandes indiquent la délivrance d’un accès au fichier.
              </p>
              {room.documents.map((d) => {
                const events = activity.filter((e) => e.id === d.document.id && e.kind !== "upload");
                return (
                  <div className="flex justify-between gap-2 border-b py-2" key={d.id}>
                    <span>{d.document.fileName}</span>
                    <span>
                      {events.length
                        ? (events.find((e) => e.kind === "view")?.count ?? 0) +
                          " ouvertures · " +
                          (events.find((e) => e.kind === "download")?.count ?? 0) +
                          " téléchargements · " +
                          events.filter(e=>e.kind.startsWith("page:")).reduce((n,e)=>n+e.count,0) +
                          " pages demandées"
                        : "Aucune demande"}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      {!report && (
        <>
          <label className="flex items-center gap-2 font-medium">
            <input
              type="checkbox"
              disabled={pending}
              checked={room.invitationsOnly}
              onChange={(e) => save({ kind: "restrict", value: e.target.checked })}
            />
            Limiter l’accès aux seules invitations
          </label>
          <p className="text-muted-foreground">
            {room.invitationsOnly
              ? "Le lien général est suspendu."
              : "Le lien général reste actif si le dossier est ouvert. Révoquer une invitation ne coupe pas ce lien."}{" "}
            Le mot de passe doit être communiqué séparément. Chaque invité confirme son adresse par code.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (group) save({ kind: "invite", email, groupId: group.id, expires, reminders });
            }}
            className="grid gap-3 md:grid-cols-3"
          >
            <label>
              Adresse de l’invité
              <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            <label>
              Groupe
              <select
                className="block h-9 w-full rounded-md border bg-background px-2"
                value={group?.id ?? ""}
                onChange={(e) => choose(e.target.value)}
              >
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} · {PERMISSION_LABELS[g.permission]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Fin anticipée (facultatif, UTC)
              <Input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
            </label>
            <label className="flex items-center gap-2 md:col-span-2">
              <input type="checkbox" checked={reminders} onChange={(e) => setReminders(e.target.checked)} />
              Relancer à J+2 et J+4 si l’espace n’a pas été ouvert
            </label>
            <Button disabled={!group || pending || room.status !== "ACTIF"}>Envoyer l’invitation</Button>
          </form>
          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer font-medium">Gérer les groupes et leurs droits</summary>
            <p className="my-2 text-muted-foreground">
              Les changements s’appliquent à toutes les invitations de ce groupe. « Aucun accès » suspend les
              invitations associées.
            </p>
            {editable.map((g) => (
              <label key={g.id} className="flex flex-wrap items-center justify-between gap-2 border-b py-2">
                {g.name}
                <select
                  className="rounded border bg-background p-2"
                  value={g.permission}
                  disabled={pending}
                  onChange={(e) => saveGroup(e.target.value, g)}
                >
                  {Object.entries(PERMISSION_LABELS)
                    .filter(([k]) => k !== "MANAGE")
                    .map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                </select>
              </label>
            ))}
            <div className="mt-3 flex flex-wrap gap-2">
              <Input
                className="max-w-sm"
                placeholder="Nom du nouveau groupe"
                maxLength={80}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
              />
              <Button disabled={pending || groupName.trim().length < 2} onClick={() => saveGroup("VIEW")}>
                Créer en mode fiches
              </Button>
            </div>
          </details>
          {group && (
            <details className="rounded-lg bg-muted/50 p-3">
              <summary className="cursor-pointer font-medium">
                Aperçu · {group.name} · {preview.length} pièces
              </summary>
              {preview.map(({ item: d, index, section }) => (
                <p key={d.id} className="mt-2">
                  {index} · {section} / {d.document.fileName} ·{" "}
                  {room.allowDownload && d.allowDownload !== false && group.permission === "VIEW_DOWNLOAD"
                    ? "Fichier"
                    : "Fiche uniquement"}
                </p>
              ))}
            </details>
          )}
        </>
      )}
      {!room.invitations.length && <p className="text-muted-foreground">Aucune invitation nominative.</p>}
      {room.invitations.map((i) => (
        <div key={i.id} className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <div className="break-all">
            <strong>{i.email}</strong> · {groups.find((g) => g.id === i.groupId)?.name ?? "Groupe indisponible"}
            <p className="text-muted-foreground">
              {i.revokedAt
                ? "Révoquée"
                : !invitationActive(i)
                  ? "Expirée"
                  : i.delivery !== "SENT"
                    ? "Envoi non confirmé"
                    : i.openedAt
                      ? "Dernier accès le " + i.openedAt.toLocaleString("fr-FR")
                      : "En attente"}{" "}
              · Fin le {i.expiresAt.toLocaleDateString("fr-FR")}
              {i.acceptedAt ? " · Accord signé le " + i.acceptedAt.toLocaleString("fr-FR") : ""}
            </p>
          </div>
          {report ? (
            <details className="w-full">
              <summary className="cursor-pointer">{i._count.events} opérations sur les fichiers · 30 dernières</summary>
              {i.events.map((e) => (
                <p key={e.id}>
                  {e.createdAt.toLocaleString("fr-FR")} ·{" "}
                  {e.kind.startsWith("page:") ? "Page "+e.kind.slice(5) : e.kind === "view" ? "Ouverture" : e.kind === "upload" ? "Dépôt" : "Téléchargement"} ·{" "}
                  {room.documents.find((d) => d.document.id === e.documentId)?.document.fileName ?? "Pièce retirée"}
                </p>
              ))}
            </details>
          ) : (
            invitationActive(i) && (
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => save({ kind: "resend", invitationId: i.id })}
                >
                  Relancer
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => save({ kind: "revoke", invitationId: i.id })}
                >
                  Révoquer
                </Button>
              </div>
            )
          )}
        </div>
      ))}
    </section>
  );
}

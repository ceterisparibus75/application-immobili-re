import { cookies } from "next/headers";
import Link from "next/link";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { loadIncidents, serviceStatus } from "@/lib/dataroom-health";

export const metadata = { title: "Supervision des datarooms" };

const date = (value: Date) =>
  value.toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" });
const titles = { scanner: "Antivirus", purge: "Purge horaire", proofs: "Contrôle du coffre" };
const labels = {
  ok: "Opérationnel",
  failed: "Incident",
  stale: "Signal absent",
  recovered: "Rétabli récemment",
};

export default async function DataroomHealthPage() {
  const societyId = await requirePageSocietyAccess((await cookies()).get("active-society-id")?.value, {
    minRole: "ADMIN_SOCIETE",
    module: "documents",
    permission: "write",
  });
  const [services, incidents] = await Promise.all([serviceStatus(), loadIncidents(societyId)]);
  return (
    <main className="space-y-6">
      <Link href="/dataroom" className="text-sm text-primary underline">
        Toutes les datarooms
      </Link>
      <div>
        <h1 className="text-2xl font-semibold">Supervision des datarooms</h1>
        <p className="text-sm text-muted-foreground">
          État des services partagés et activité de la société active. Heures de Paris.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <form method="get">
          <button type="submit" className="rounded-md border bg-card px-3 py-2 font-medium">
            Actualiser les contrôles
          </button>
        </form>
        <span>État au {date(new Date())}</span>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {services.map((s) => (
          <section key={s.service} className="rounded-xl border bg-card p-4">
            <h2 className="font-medium">{titles[s.service]}</h2>
            <p className={s.state === "ok" ? "text-success" : "text-warning"}>{labels[s.state]}</p>
            <p className="text-sm text-muted-foreground">
              {s.checkedAt ? date(s.checkedAt) : "En attente du premier contrôle"}
            </p>
            {s.state !== "ok" && (
              <p className="mt-2 text-sm">
                {s.state === "recovered"
                  ? "Le service répond de nouveau. Surveillez le prochain contrôle."
                  : s.service === "scanner"
                    ? "Les nouveaux dépôts restent en attente. Vérifiez le scanner avant toute remise."
                    : s.service === "purge"
                      ? "Vérifiez la tâche horaire et le stockage des transferts expirés."
                      : "Vérifiez les preuves signalées et le dernier passage de la tâche horaire."}
              </p>
            )}
          </section>
        ))}
      </div>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="font-semibold">À surveiller dans cette société</h2>
        <p>
          {incidents.pending} pièce(s) en attente d’analyse · {incidents.rejected} pièce(s) refusée(s) sur les
          brouillons actifs · {incidents.expired} transfert(s) expiré(s) restant à purger
        </p>
        <p>
          {incidents.invalid} preuve(s) non conforme(s) dans le coffre · {incidents.unchecked} en attente du
          premier contrôle
        </p>
        {incidents.invalid > 0 && (
          <Link
            className="block text-sm text-primary underline"
            href="/signatures?filter=review&origin=agreement"
          >
            Accords à vérifier ce mois-ci · changez de mois pour les dossiers antérieurs
          </Link>
        )}
        {incidents.bursts.map((item) => (
          <p key={item.id} className="text-warning break-all">
            {item.name} · {item.email} · {item.count} demandes de téléchargement en 10 minutes
          </p>
        ))}
        <p className="text-sm text-muted-foreground">
          Dès 10 demandes par invitation en 10 minutes, vérifiez l’activité avec le destinataire avant une
          éventuelle révocation. Ces demandes ne prouvent pas la réception des fichiers.
        </p>
        <Link href="/transferts" className="text-sm text-primary underline">
          Consulter les transferts
        </Link>
      </section>
      <section className="space-y-2">
        <h2 className="font-semibold">Derniers accès nominatifs et exports de clôture</h2>
        <p className="text-sm text-muted-foreground">
          50 événements les plus récents, toutes datarooms de la société confondues.
        </p>
        {incidents.events.length === 0 && <p>Aucune activité enregistrée.</p>}
        <ul className="divide-y">
          {incidents.events.map((item) => (
            <li key={item.id} className="grid gap-1 py-3 text-sm md:grid-cols-4">
              <time dateTime={item.at.toISOString()}>{date(item.at)}</time>
              <span className="break-words">{item.name}</span>
              <span className="break-all">{item.actor}</span>
              <span>{item.action}</span>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

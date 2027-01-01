import { OperationForm, OperationBoundary } from "./operation-form";
import { operationScope } from "@/lib/operation-scope";
import { recordSchema } from "@/lib/operations-register";
import { formatDateTime } from "@/lib/utils";
import { prisma } from "@/lib/prisma";

async function loadRegister() {
  const scope = await operationScope();
  if (!scope) return null;
  const rows = await prisma.appSetting.findMany({
    where: { key: { startsWith: scope.prefix } },
    select: { key: true, value: true, createdAt: true },
    orderBy: [{ createdAt: "desc" }, { key: "desc" }],
    take: 50,
  });
  const log = rows.map(row => ({
    ...recordSchema.parse(JSON.parse(row.value).entry), key: row.key, date: row.createdAt,
  }));
  return { ...scope, log };
}

export async function OperationsPanel() {
  const result = await loadRegister().catch(() => undefined);
  if (!result) return <p role="status">{result === null
    ? "Registre réservé aux super administrateurs de la société active."
    : "Registre indisponible. Actualisez avant toute nouvelle saisie."}</p>;
  const { societyId, userId, name, log } = result;
  const field = "block mt-1 p-2 w-full rounded-md border bg-background text-sm";
  return (
    <OperationBoundary key={JSON.stringify([societyId, userId])} societyId={societyId}>
      <div className="rounded-xl border p-4 space-y-3">
        <h2 className="font-semibold">Registre des interventions · {name}</h2>
        <p className="text-sm text-muted-foreground">
          50 dernières déclarations de cette société. Les résultats déclarés
          restent distincts des signaux automatiques.
        </p>
        <details>
          <summary className="cursor-pointer font-medium text-sm">
            Ajouter une intervention
          </summary>
          <OperationForm societyId={societyId} userId={userId}>
            <p id="operation-privacy" className="sm:col-span-2">
              Chaque ajout est conservé et visible par les super administrateurs de cette société.
              Utilisez une référence interne. Ne saisissez aucune donnée client,
              aucun mot de passe ni autre information confidentielle.
            </p>
            <label>
              Intervenant
              <select className={field} name="author" defaultValue="Équipe">
                {recordSchema.shape.author.options.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label>
              Environnement
              <select className={field} name="deployment">
                {recordSchema.shape.deployment.options.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label>
              Correctif
              <input
                aria-describedby="operation-privacy" name="subject"
                required
                minLength={3}
                maxLength={140}
                className={field}
              />
            </label>
            <label>
              Commit Git facultatif
              <input aria-describedby="operation-privacy" name="sha" pattern="[a-f0-9]{7,40}" className={field} />
            </label>
            <label>
              Tests et résultats
              <textarea
                aria-describedby="operation-privacy" name="tests"
                required
                minLength={2}
                maxLength={240}
                className={field}
              />
            </label>
            <label>
              Points ouverts
              <textarea aria-describedby="operation-privacy" name="pending" maxLength={360} className={field} />
            </label>
          </OperationForm>
        </details>
        {!log.length ? (
          <p className="text-sm">Aucune intervention enregistrée.</p>
        ) : null}
        {log.map((e) => (
          <article key={e.key} className="border-t pt-3 text-sm break-words">
            <p className="text-muted-foreground">
              {formatDateTime(e.date)} · {e.author} · {e.deployment} ·{" "}
              <code>{e.sha || "Sans commit"}</code>
            </p>
            <h3 className="font-semibold">{e.subject}</h3>
            <p>Tests — {e.tests}</p>
            {e.pending && (
              <p className="text-warning">À suivre — {e.pending}</p>
            )}
          </article>
        ))}
      </div>
    </OperationBoundary>
  );
}

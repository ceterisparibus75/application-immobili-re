export type Signal = {
  at: Date; org: string; actor: string | null; action: string; entity: string;
  event: string | null; role: string | null; target: string | null; bank: boolean;
};

export const reasons = {
  report: "Configuration de rapport modifiée",
  admin: "Attribution administrative ou invitation",
  bank: "Demande de changement bancaire",
  integration: "Clé API ou webhook ajouté ou modifié",
  delegate: "Mandataire ajouté ou modifié",
  locked: "Compte verrouillé",
  failed: "Échecs de connexion répétés",
  export: "Export après une connexion précédée de plusieurs échecs",
  volume: "Au moins 20 consultations ou téléchargements en 5 minutes",
  sensitive: "Action sensible dans les 30 minutes suivant une attribution administrative",
  gap: "Interruption de la collecte de sécurité",
  overflow: "Volume maximal de collecte atteint",
};
type Reason = keyof typeof reasons;
const minute = 60000;

export function detectSignals(rows: Signal[], since: Date) {
  const states = new Map<string, { grant: number; login: number; failed: number[]; views: number[] }>();
  const alerts = new Set<Reason>();
  function state(org: string, user: string) {
    const key = JSON.stringify([org, user]);
    if (!states.has(key)) states.set(key, { grant: -Infinity, login: -Infinity, failed: [], views: [] });
    return states.get(key)!;
  }
  for (const row of rows) {
    const t = +row.at;
    const flag = (reason: Reason) => { if (t > +since) alerts.add(reason); };
    if (row.action !== "DELETE" && ["User", "UserSociety"].includes(row.entity) &&
        ["ADMIN_SOCIETE", "SUPER_ADMIN"].includes(row.role ?? "")) {
      if (row.target) state(row.org, row.target).grant = t;
      flag("admin");
    }
    const integration = row.action !== "DELETE" && ["ApiKey", "Webhook"].includes(row.entity);
    if (integration) flag("integration");
    if (row.entity === "TenantMandataire" && row.action !== "DELETE") flag("delegate");
    if (row.entity === "ReportSchedule" && ["CREATE", "UPDATE", "DELETE"].includes(row.action)) flag("report");
    if (row.bank) flag("bank");
    if (row.event === "ACCOUNT_LOCKED") flag("locked");
    if (!row.actor) continue;
    const s = state(row.org, row.actor);
    if ((row.bank || integration) && t - s.grant <= 30 * minute) flag("sensitive");
    if (row.event === "LOGIN_FAILED" || row.event === "ACCOUNT_LOCKED") {
      s.failed = s.failed.filter(x => t - x <= 10 * minute);
      s.failed.push(t);
      if (s.failed.length === 5) flag("failed");
    }
    if (row.event === "LOGIN_SUCCESS" || row.event === "TWO_FACTOR_LOGIN") {
      if (s.failed.filter(x => t - x <= 10 * minute).length >= 5) s.login = t;
      s.failed = [];
    }
    if (row.action === "EXPORT") {
      if (t - s.login <= 15 * minute) flag("export");
      if (row.entity === "StorageObject") {
        s.views = s.views.filter(x => t - x <= 5 * minute);
        s.views.push(t);
        if (s.views.length === 20) flag("volume");
      }
    }
  }
  return alerts;
}

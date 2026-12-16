// Tâches lancées par /api/cron/daily-maintenance (déplacées hors de la route : Next.js 16.5
// refuse qu'un fichier route.ts exporte autre chose que ses gestionnaires HTTP).

type CronCadence = "daily" | "weekly-monday" | "monthly-first";

export type CronTask = {
  path: string;
  cadence: CronCadence;
};

const TASKS: CronTask[] = [
  { path: "/api/cron/ai-retry", cadence: "daily" },
  { path: "/api/cron/generate-drafts", cadence: "daily" },
  { path: "/api/cron/sync-einvoices", cadence: "daily" },
  { path: "/api/cron/sync-bank", cadence: "daily" },
  { path: "/api/cron/sync-subscriptions", cadence: "daily" },
  { path: "/api/cron/send-reports", cadence: "daily" },
  { path: "/api/cron/run-workflows", cadence: "daily" },
  { path: "/api/cron/lease-alerts", cadence: "daily" },
  { path: "/api/cron/invoice-reminder", cadence: "weekly-monday" },
  { path: "/api/cron/insurance-reminder", cadence: "weekly-monday" },
  { path: "/api/cron/sync-indices", cadence: "daily" },
  { path: "/api/cron/rent-revisions", cadence: "daily" },
];

export function getDueCronTasks(now = new Date()): CronTask[] {
  const isMonday = now.getUTCDay() === 1;
  const isFirstDayOfMonth = now.getUTCDate() === 1;

  return TASKS.filter((task) => {
    if (task.cadence === "daily") return true;
    if (task.cadence === "weekly-monday") return isMonday;
    if (task.cadence === "monthly-first") return isFirstDayOfMonth;
    return false;
  });
}

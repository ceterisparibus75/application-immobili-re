import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronHttpStatus, readCronOutcome, type CronOutcome } from "@/lib/cron-result";

type CronCadence = "daily" | "weekly-monday" | "monthly-first";

type CronTask = {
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

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  const cronSecret = env.CRON_SECRET;

  if (!cronSecret || !verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: "Non autorise" }, { status: 401 });
  }

  const now = new Date();
  const dueTasks = getDueCronTasks(now);
  const results: Array<{
    path: string;
    ok: boolean;
    outcome: CronOutcome;
    status: number | null;
    body?: unknown;
    error?: string;
  }> = [];

  for (const task of dueTasks) {
    try {
      const response = await fetch(new URL(task.path, req.url), {
        method: "GET",
        headers: {
          Authorization: `Bearer ${cronSecret}`,
          "x-cron-orchestrator": "daily-maintenance",
        },
        cache: "no-store",
      });

      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = await response.text();
      }

      // A248 : issue lue selon la règle commune (statut HTTP + `outcome`).
      const outcome = readCronOutcome(response.status, body);
      results.push({
        path: task.path,
        ok: outcome === "success",
        outcome,
        status: response.status,
        body,
      });
    } catch (error) {
      results.push({
        path: task.path,
        ok: false,
        outcome: "failure",
        status: null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const failed = results.filter((result) => result.outcome === "failure").length;
  const partial = results.filter((result) => result.outcome === "partial").length;
  const succeeded = results.length - failed - partial;
  // Une tâche partielle compte comme une réussite partielle : le rattrapage
  // n'est en échec total que si aucune tâche n'a abouti, même en partie.
  const outcome: CronOutcome =
    failed === 0 && partial === 0 ? "success" : succeeded + partial === 0 ? "failure" : "partial";
  const payload = {
    success: outcome === "success",
    outcome,
    executed: results.length,
    failed,
    partial,
    results,
  };

  if (outcome !== "success") {
    console.error("[cron/daily-maintenance]", payload);
  }

  return NextResponse.json(payload, { status: cronHttpStatus(outcome) });
}

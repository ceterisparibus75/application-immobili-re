import { NextRequest, NextResponse } from "next/server";
import { detectPendingRevisions } from "@/lib/rent-revision-detection";
import { runRevisionIntegrityChecks } from "@/lib/rent-revision-integrity-runner";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");

  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  try {
    const now = new Date();
    const results = await detectPendingRevisions({ now });

    if (results.errors.length > 0) {
      console.error(
        "[cron/rent-revisions]",
        `${results.created} révision(s) créée(s)`,
        `${results.errors.length} erreur(s)`,
        results.errors
      );
    }

    // M6 : contrôle de cohérence après la détection (mémorisé sur le bail).
    const integrity = await runRevisionIntegrityChecks({ now });
    if (integrity.errors.length > 0) {
      console.error("[cron/rent-revisions] contrôle de cohérence", integrity.errors);
    }

    // A248 : règle commune des tâches planifiées (src/lib/cron-result.ts).
    // Bail traité = proposition créée, échéance sans variation ou blocage noté.
    return cronJsonResponse({
      ...results,
      integrity: {
        checked: integrity.checked,
        withIssues: integrity.withIssues,
        issues: integrity.issues,
        errors: integrity.errors.length,
      },
    }, {
      succeeded: (results.created ?? 0) + (results.autoValidated ?? 0) + (results.blocked ?? 0) + (integrity.checked ?? 0),
      failed: (results.errors?.length ?? 0) + (integrity.errors?.length ?? 0),
    });
  } catch (error) {
    console.error("[cron/rent-revisions]", error);
    return NextResponse.json(
      { error: "Erreur lors de la détection des révisions" },
      { status: 500 }
    );
  }
}

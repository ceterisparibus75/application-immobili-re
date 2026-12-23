import { NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { loadRevisionCalendar } from "@/lib/indexation-dashboard";
import { revisionCalendarToCsv } from "@/lib/indexation-tracking";

/** GET /api/indices/calendar.csv — calendrier prévisionnel des révisions (12 mois). */
export async function GET() {
  try {
    const context = await requireActiveSocietyRouteContext({ access: { module: "baux", permission: "read" }, minRole: "LECTURE" });
    if (context instanceof NextResponse) return context;

    const now = new Date();
    const calendar = await loadRevisionCalendar(context.societyId, { now });
    const csv = revisionCalendarToCsv(calendar);
    const stamp = now.toISOString().slice(0, 10);

    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="calendrier-revisions-${stamp}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[GET /api/indices/calendar.csv]", error);
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: "Erreur lors de l'export du calendrier des révisions" } },
      { status: 500 }
    );
  }
}

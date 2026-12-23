import { NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { getPisteToken, isPisteConfigured } from "@/lib/piste";

export async function GET() {
  const ctx = await requireActiveSocietyRouteContext({
    minRole: "ADMIN_SOCIETE",
    access: { module: "parametres", permission: "write" },
  });
  if (ctx instanceof NextResponse) return ctx;

  if (!isPisteConfigured()) {
    return NextResponse.json({ ok: false, message: "PISTE non configuré" }, { status: 400 });
  }

  try {
    await getPisteToken();
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { ok: false, message: "Échec de l'authentification PISTE" },
      { status: 500 },
    );
  }
}

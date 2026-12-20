import { prisma } from "@/lib/prisma";
export const dynamic = "force-dynamic";
export async function GET() {
  const row = await prisma.bankJobStatus.findUnique({ where: { id: "security-monitor" } }).catch(() => null);
  const ok = row?.healthy && Date.now() - row.checkedAt.getTime() < 15 * 60000;
  return new Response(null, { status: ok ? 204 : 503, headers: { "Cache-Control": "no-store" } });
}

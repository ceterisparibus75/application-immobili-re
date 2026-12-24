import { headers } from "next/headers";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { treasuryDashboard } from "@/actions/treasury";
import { TreasuryBoard } from "./treasury-board";

export const metadata = { title: "Trésorerie groupe" };

export default async function TreasuryPage() {
  const societyId = await requirePageSocietyAccess((await headers()).get("x-society-id"));
  const data = societyId ? await treasuryDashboard(societyId) : null;
  if (!data) return <p role="alert">Droits de lecture insuffisants pour le pilotage de trésorerie.</p>;
  return <TreasuryBoard key={societyId} deals={data.deals} initial={data.entities} today={data.today} />;
}

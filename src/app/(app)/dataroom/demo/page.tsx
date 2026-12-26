import { getFullSession } from "@/lib/auth-session";
import { redirect } from "next/navigation";
import { DemoRoomClient } from "./room";
export const metadata = { title: "Démonstration de la dataroom" };
export default async function DemoPage() {
  const session = await getFullSession();
  if (!session?.user?.id) redirect("/login");
  return <DemoRoomClient />;
}

import { getSocietyUsageTier } from "@/lib/plan-limits";
import { includesTier, roomTierOf, type RoomTier } from "./dataroom-plans";
export async function dataroomTier(societyId: string) {
  return roomTierOf((await getSocietyUsageTier(societyId)).planId);
}
export async function hasDataroomTier(societyId: string, requested: RoomTier) {
  return includesTier(await dataroomTier(societyId), requested);
}
export async function checkDataroomSignature(societyId: string): Promise<{ allowed: boolean; message?: string }> {
  return (await hasDataroomTier(societyId, "BUSINESS"))
    ? { allowed: true }
    : { allowed: false, message: "La signature de confidentialité nécessite Dataroom Business ou Enterprise." };
}

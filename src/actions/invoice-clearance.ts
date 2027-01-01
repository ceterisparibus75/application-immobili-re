"use server";

import { revalidatePath } from "next/cache";
import { requireSocietyActionContext } from "@/lib/action-society";
import { recordClearance } from "@/lib/invoice-clearance";

export async function reviewInvoice(societyId:string, id:string, version:string, decision:unknown) {
  try {
    const {userId} = await requireSocietyActionContext(societyId,
      {minRole:"COMPTABLE",module:"facturation",permission:"write"});
    if (!await recordClearance(societyId,id,userId,version,decision)) return false;
    revalidatePath("/facturation");
    revalidatePath(`/facturation/${id}`);
    return true;
  } catch {
    return false;
  }
}

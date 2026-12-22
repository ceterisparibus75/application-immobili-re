import { prisma } from "@/lib/prisma";

type Expense={id:string;bankTransactionId:string|null;supplierInvoice:{bankJournalEntryId:string|null}|null};
export async function linkedExpenses(societyId:string,rows:Expense[]) {
  const links=new Set<string>();
  for (let n=0;n<rows.length;n+=2000) {
    const batch=rows.slice(n,n+2000);
    const ids=batch.flatMap(c=>c.bankTransactionId?[c.bankTransactionId]:[]);
    const journal=batch.flatMap(c=>c.supplierInvoice?.bankJournalEntryId?[c.supplierInvoice.bankJournalEntryId]:[]);
    if(!ids.length&&!journal.length) continue;
    const bank=await prisma.bankTransaction.findMany({where:{bankAccount:{societyId},isReconciled:true,
      OR:[{id:{in:ids}},{journalEntryId:{in:journal}}]},select:{id:true,journalEntryId:true}});
    const matched=new Set(bank.map(t=>t.id));
    const entries=new Set(bank.map(t=>t.journalEntryId));
    for (const c of batch) if((c.bankTransactionId&&matched.has(c.bankTransactionId)) ||
        (c.supplierInvoice?.bankJournalEntryId&&entries.has(c.supplierInvoice.bankJournalEntryId))) links.add(c.id);
  }
  return links;
}

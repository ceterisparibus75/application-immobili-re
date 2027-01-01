import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { ReceiptFilter } from "./receipt-filter";

export async function ReceiptHistory(scope:{societyId:string;leaseId:string;tenantId:string}){
  if(!await getOptionalSocietyActionContext(scope.societyId,{module:"facturation",permission:"read"}))return null;
  const current=await prisma.invoice.findFirst({
    where:{...scope,invoiceType:"QUITTANCE",status:{notIn:["BROUILLON","ANNULEE"]}},
    orderBy:[{createdAt:"desc"},{id:"desc"}],
    select:{id:true,invoiceNumber:true,issueDate:true,fileUrl:true,sentBy:true,sentAt:true}
  });
  if(!current)return <p>Aucune quittance du titulaire actuel pour ce bail.</p>;
  const proofs=await prisma.emailDeliveryProof.findMany({
    where:{...scope,invoiceId:current.id,entityId:current.id,entityType:"Invoice"},
    orderBy:[{createdAt:"desc"},{id:"desc"}],
    select:{createdAt:true,recipientEmail:true,status:true,deliveredAt:true,attachmentStoragePath:true,bouncedAt:true,complainedAt:true}
  });
  const issued=current.issueDate.toLocaleDateString("sv-SE",{timeZone:"Europe/Paris"});
  const recipients=[...new Set(proofs.filter(p=>p.createdAt.toLocaleDateString("sv-SE",{timeZone:"Europe/Paris"})===issued).map(p=>p.recipientEmail))];
  return <section className="space-y-2 rounded-xl border p-4">
    <h2>Dernière quittance du titulaire actuel · {current.invoiceNumber}</h2>
    <p>Émission du {current.issueDate.toLocaleDateString("fr-FR")} · liste initiale non certifiée. Les adresses ci-dessous proviennent des envois enregistrés, indépendamment des contacts actuels.</p>
    <p>Destinataires constatés le jour de l’émission · {recipients.join(", ")||"aucune preuve datée ce jour"}</p>
    {current.sentAt && <p>Envoi renseigné le {current.sentAt.toLocaleDateString("fr-FR")} · {current.sentBy||"adresse non renseignée"}</p>}
    <ReceiptFilter rows={proofs.map(p=>({email:p.recipientEmail,day:p.createdAt.toLocaleDateString("sv-SE",{timeZone:"Europe/Paris"}),status:p.status,
      delivered:!!current.fileUrl && current.fileUrl===p.attachmentStoragePath && p.status==="DELIVERED" && !!p.deliveredAt && !p.bouncedAt && !p.complainedAt}))}/>
  </section>;
}

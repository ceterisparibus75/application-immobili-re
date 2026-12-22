import {headers} from "next/headers";
import Link from "next/link";
import {prisma} from "@/lib/prisma";
import {getOptionalSocietyActionContext} from "@/lib/action-society";
import {requirePageSocietyAccess} from "@/lib/active-society";
import {ChargeSteps} from "../_components/charge-steps";
import {Controls,Assign} from "./controls";
import {syndicFiles} from "@/lib/syndic-links";

export const metadata={title:"Extranets des syndics"};
export const maxDuration=120;
export default async function Page({searchParams}:{searchParams:Promise<{year?:string;buildingId?:string}>}){
  const societyId=await requirePageSocietyAccess((await headers()).get("x-society-id"),"GESTIONNAIRE");
  const params=await searchParams;
  const year=/^20\d{2}$/.test(params.year??"")?Number(params.year):new Date().getFullYear()-1;
  const admin=await getOptionalSocietyActionContext(societyId,"ADMIN_SOCIETE");
  const buildings=await prisma.building.findMany({where:{societyId},orderBy:{name:"asc"},select:{id:true,name:true,
    syndicSource:{select:{label:true,revision:true,tag:true,message:true,checkedAt:true,societyId:true}},
    charges:{where:{societyId,supplierName:{not:null},OR:[{description:{contains:"copropri",mode:"insensitive"}},{supplierName:{contains:"syndic",mode:"insensitive"}}]},orderBy:{date:"desc"},take:1,select:{supplierName:true}}
  }});
  const files=await syndicFiles(societyId);
  return <div className="space-y-5">
    <h1 className="text-2xl font-bold">Extranets des syndics</h1>
    <ChargeSteps active={5} year={year}/>
    <div className="space-y-2 rounded-xl border bg-card p-5 text-sm">
      <h2 className="font-semibold">{buildings.filter(b=>b.syndicSource).length} / {buildings.length} immeubles configurés · {files.filter(f=>!f.fiscalYear&&f.kind!=="CALL").length} pièces à classer</h2>
      <p>Activez le portail du syndic dans <a href="https://app.getmyinvoices.com/" target="_blank" rel="noreferrer" className="text-primary underline">GetMyInvoices</a>, puis sélectionnez ici la source correspondante. Ce service tiers nécessite un compte distinct. La couverture dépend du portail. Une source fournisseur reprend uniquement les fichiers déjà collectés par le service.</p>
      <p>Lecture quotidienne des PDF, PNG et JPEG de 20 Mo maximum. Les lots suivants sont repris toutes les 15 minutes. Un exercice explicite ou une étiquette « Exercice-2025 » rattache la pièce aux décomptes de l’immeuble. Vérifiez les pièces ambiguës ci-dessous. Les appels de fonds restent séparés.</p>
    </div>
    {buildings.map(({id,name,syndicSource,charges})=>{
      const source=syndicSource?.societyId===societyId?syndicSource:null;
      const list=files.filter(f=>f.buildingId===id);
      return <section key={id} id={"immeuble-"+id} className="scroll-mt-32 rounded-xl border bg-card p-5 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">{name}</h2>
          <Link className="text-primary underline" href={"/charges/suivi-annuel?year="+year+"&buildingId="+id}>Suivi {year}</Link></div>
        <p className="my-2 text-muted-foreground">{source?source.label+(source.tag?" · "+source.tag:"")+" · "+source.message:"Non connecté"+(charges[0]?.supplierName?" · Fournisseur relevé sur les charges — "+charges[0].supplierName:"")}</p>
        {source?.checkedAt&&<p className="mb-3">Dernière tentative le {source.checkedAt.toLocaleString("fr-FR",{timeZone:"Europe/Paris"})}</p>}
        {admin?<Controls key={source?.revision??"new"} buildingId={id} societyId={societyId} revision={source?.revision}/>:<p>Configuration réservée aux administrateurs de la société.</p>}
        {!!list.length&&<details className="mt-4" open={list.some(f=>!f.fiscalYear&&f.kind!=="CALL")}>
          <summary className="cursor-pointer font-medium">{list.length} pièce(s) dans la GED · Tous exercices</summary>
          {list.map(f=><div key={f.documentId} className="flex flex-wrap items-center justify-between gap-2 border-t py-3">
            <Link href={"/documents?documentId="+f.documentId} className="break-all text-primary underline">{f.document.fileName}</Link>
            {f.document.thirdPartyStatement?<span>Relevé lié · {f.fiscalYear}</span>:<Assign key={f.version} societyId={societyId} buildingId={id} documentId={f.documentId} version={f.version} kind={f.kind} fiscalYear={f.fiscalYear}/>}
          </div>)}
        </details>}
      </section>;
    })}
  </div>;
}

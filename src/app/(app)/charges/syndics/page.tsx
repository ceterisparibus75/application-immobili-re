import {headers} from "next/headers";
import Link from "next/link";
import {prisma} from "@/lib/prisma";
import {getOptionalSocietyActionContext} from "@/lib/action-society";
import {requirePageSocietyAccess} from "@/lib/active-society";
import {ChargeSteps} from "../_components/charge-steps";
import {Runs} from "./runs";
import {Direct} from "./direct";
import {allowedOrigins,directAccount,normalize} from "@/lib/syndic-automatic";
import {Controls,Assign,Automatic} from "./controls";
import {syndicFiles} from "@/lib/syndic-links";

export const metadata={title:"Extranets des syndics"};
export const maxDuration=300;
export default async function Page({searchParams}:{searchParams:Promise<{year?:string;buildingId?:string}>}){
  const societyId=await requirePageSocietyAccess((await headers()).get("x-society-id"),"GESTIONNAIRE");
  const params=await searchParams;
  const year=/^20\d{2}$/.test(params.year??"")?Number(params.year):new Date().getFullYear()-1;
  const admin=await getOptionalSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "charges", permission: "read" });
  const buildings=await prisma.building.findMany({where:{societyId},orderBy:{name:"asc"},select:{id:true,name:true,addressLine1:true,
    syndicSource:{select:{resume:true,account:true,label:true,revision:true,portalUrl:true,message:true,checkedAt:true,societyId:true}},
    charges:{where:{societyId,supplierName:{not:null},OR:[{description:{contains:"copropri",mode:"insensitive"}},{supplierName:{contains:"syndic",mode:"insensitive"}}]},orderBy:{date:"desc"},take:1,select:{supplierName:true}}
  }});
  const files=await syndicFiles(societyId);
  return <div className="space-y-5">
    <h1 className="text-2xl font-bold">Extranets des syndics</h1>
    <ChargeSteps active={5} year={year}/>
    <div className="space-y-2 rounded-xl border bg-card p-5 text-sm">
      <h2 className="font-semibold">{buildings.filter(b=>b.syndicSource?.portalUrl).length} / {buildings.length} portails associés · {buildings.filter(b=>b.syndicSource?.account===directAccount).length} accès enregistrés · {files.filter(f=>!f.fiscalYear&&f.kind!=="CALL").length} pièces à classer</h2>
      <p>La collecte automatique (bêta) fonctionne navigateur fermé. Premier contrôle en file d’attente, puis un passage quotidien. Les PDF reconnus sont vérifiés par référence avant archivage. Les scans illisibles ou sans référence sont écartés.</p>
      <p>Pour un dépôt manuel, utilisez l’extension gratuite ou sélectionnez vos téléchargements. Vérifiez la destination avant le dépôt. Les pièces sans exercice certain restent à classer.</p>
      <details className="pt-1"><summary className="cursor-pointer font-medium text-primary">Transfert direct avec Chrome ou Edge</summary>
        <ol className="ml-5 mt-2 list-decimal space-y-1">
          <li><a href="/mygestia-syndics.zip" download className="text-primary underline">Télécharger l’extension MyGestia</a> et décompresser l’archive.</li>
          <li>Dans chrome://extensions ou edge://extensions, activer le mode développeur puis charger le dossier décompressé. Respectez les règles de votre organisation.</li>
          <li>Actualiser cette page, ouvrir l’extranet avec le bouton de l’immeuble et afficher ses documents. Cliquer sur l’extension dans la barre du navigateur, puis choisir les PDF à transférer.</li>
        </ol>
        <p className="mt-2">Le transfert détecte les liens PDF visibles hébergés par le portail. Pour les téléchargements générés par un bouton, utilisez le suivi d’un dossier dédié. Seul le transfert manuel s’arrête à la fermeture de cet onglet.</p>
      </details>
    </div>
    {buildings.map(({id,name,addressLine1,syndicSource,charges})=>{
      const source=syndicSource?.societyId===societyId?syndicSource:null;
      const list=files.filter(f=>f.buildingId===id);
      return <section key={id} id={"immeuble-"+id} className="scroll-mt-32 rounded-xl border bg-card p-5 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">{name}</h2>
          <Link className="text-primary underline" href={"/charges/suivi-annuel?year="+year+"&buildingId="+id}>Suivi {year}</Link></div>
        {source?.portalUrl?<Direct key={id+source.portalUrl} societyId={societyId} buildingId={id} name={name} url={source.portalUrl} revision={source.revision} label={source.label}/>:<p className="mt-2">Accès à configurer {charges[0]?.supplierName&&"· "+charges[0].supplierName}</p>}
        {source?.portalUrl&&<div className="my-3 rounded-lg border bg-muted/30 p-4">
          <h3 className="font-medium">Collecte automatique · {source.account===directAccount?"Accès enregistré · "+source.message:allowedOrigins(source.portalUrl).length?"Non activée":"Portail personnalisé non compatible"}</h3>
          {source.account===directAccount&&source.checkedAt&&<p>Dernier contrôle le {source.checkedAt.toLocaleString("fr-FR",{timeZone:"Europe/Paris"})}</p>}
          <Runs key={id+source.revision} societyId={societyId} buildingId={id} revision={source.revision} admin={!!admin}
            enabled={source.account===directAccount} active={["running","reading","testing"].includes(source.resume)}/>
          {admin&&(allowedOrigins(source.portalUrl).length>0||source.account===directAccount)&&<Automatic paused={source.resume==="paused"} address={buildings.some(b=>b.id!==id&&normalize(b.addressLine1)===normalize(addressLine1))?"":addressLine1} key={source.revision} enabled={source.account===directAccount} label={source.label} societyId={societyId} buildingId={id} revision={source.revision}/>}
        </div>}
        {admin?<Controls key={source?.revision??"new"} buildingId={id} societyId={societyId} revision={source?.revision??""} url={source?.portalUrl??""} supplier={source?.label??charges[0]?.supplierName??""}/>:!source?.portalUrl&&<p>Configuration réservée aux administrateurs de la société.</p>}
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

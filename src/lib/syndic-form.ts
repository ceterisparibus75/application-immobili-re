import type {Page, Request} from "playwright-core";
import {acceptsUrl,allowedOrigins,allowsPortalApi} from "./syndic-automatic";

// Catégories fermées uniquement. Aucun texte du portail ni URL dans l’historique.
export function formNotice(text:string){
  const copy=text.replace(/\s+/g," ");
  if(/trop de tentatives|compte (?:a été |est )?(?:bloqué|verrouillé|suspendu)|too many requests/i.test(copy))
    return "Compte bloqué ou tentatives limitées. Attendez la levée du blocage par le syndic.";
  if(/captcha|code (?:de |à )?(?:sécurité|vérification|usage unique)|code (?:vous a été |de connexion )?envoyé|confirmez votre identité|vérifiez votre (?:messagerie|boîte)|validation en deux étapes/i.test(copy))
    return "Validation de sécurité demandée sur le portail du syndic.";
  if(/(?:identifiant|adresse (?:e-?mail|électronique)|mot de passe|identifiants|combinaison)[^.!?]{0,40}(?:incorrect|invalide|inconnu|erroné|non reconnu)|(?:invalid|incorrect) (?:username|password|credentials)|échec de l.authentification|aucun compte (?:ne correspond|associé)/i.test(copy))
    return "Le portail refuse les informations de connexion. Vérifiez l’accès sur le site du syndic.";
  if(/mot de passe (?:a )?expiré|vous devez (?:modifier|renouveler) votre mot de passe/i.test(copy))
    return "Activation ou renouvellement du mot de passe demandé par le syndic.";
  if(/service (?:temporairement )?indisponible|une erreur (?:technique |inattendue )?est survenue|réessayez (?:plus tard|ultérieurement)/i.test(copy))
    return "Le portail signale une erreur de service. Réessayez ultérieurement.";
}

export function observeSubmission(page:Page,portal:string){
  const origins=allowedOrigins(portal);
  let status=0,failed=false,external=false,sent=false,active=false;
  let verification=false;
  let pending=new WeakSet<Request>();
  let baseline:string[]=[];
  const lines=async()=>(await page.locator("body").innerText({timeout:1500}).catch(()=>"")).split("\n").map(formNotice).filter((value):value is NonNullable<typeof value>=>!!value);
  let before=new Set<string>();
  const notices=()=>page.locator('[role=alert]:visible,[aria-live]:visible,.alert-error:visible,.error:visible,.mat-mdc-form-field-error:visible,mat-error:visible,.Mui-error:visible,h1:visible,h2:visible,form p:visible').allInnerTexts();
  const eligible=(req:Request)=>active&&["document","fetch","xhr"].includes(req.resourceType())&&
    (acceptsUrl(req.url(),origins)||allowsPortalApi(portal,req.url(),req.resourceType()));
  page.on("request",req=>{
    if(active)pending.add(req);
    if(eligible(req))sent=true;
  });
  page.on("requestfailed",req=>{
    if(!pending.has(req))return;
    if(active&&/captcha|challenges\.cloudflare\.com/i.test(new URL(req.url()).hostname))verification=true;
    if(eligible(req))failed=true;
    else if(active&&["document","fetch","xhr"].includes(req.resourceType()))external=true;
  });
  page.on("response",response=>{
    if(pending.has(response.request())&&eligible(response.request())&&response.status()>=400)status=response.status();
  });
  return {
    async begin(){before=new Set(await lines());baseline=await notices();pending=new WeakSet<Request>();verification=false;active=true;sent=false;failed=false;external=false;status=0},
    async reason(){
      const notice=(await notices()).filter(t=>!baseline.includes(t)).map(formNotice).find(Boolean);
      if(notice)return notice;
      const changed=(await lines()).find(line=>!before.has(line));
      if(changed)return changed;
      if(await page.locator("input:visible:invalid,input:visible[aria-invalid=true]").count())
        return "Le formulaire signale un champ invalide.";
      if(verification)return "Vérification de sécurité externe indisponible. Ouvrez le portail officiel.";
      if(status)return "Une requête au portail a reçu le statut HTTP "+status+".";
      if(failed)return "La requête au service du syndic a échoué.";
      if(external)return "Un service externe au portail n’a pas pu être chargé.";
      if(!sent)return "Aucune requête au portail après validation du formulaire.";
      return "Requête envoyée, connexion non confirmée.";
    }
  };
}

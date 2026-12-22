import {it,expect} from "vitest";
import {observeSubmission,formNotice} from "./syndic-form";

it.each([
  ["Identifiant ou mot de passe incorrect", "refuse"],
  ["Votre compte est verrouillé", "bloqué"],
  ["Un code de vérification vous a été envoyé","sécurité"],
  ["Votre mot de passe a expiré","renouvellement"],
  ["Une erreur technique est survenue","service"]
])("classe le message %s sans exposer de valeur du formulaire",(copy,kind)=>{
  const result=formNotice(copy+" exemple@example.org");
  expect(result).toContain(kind);
  expect(result).not.toContain("exemple");
});
it("ignore les liens permanents de récupération",()=>{
  expect(formNotice("Première connexion ? Créez votre compte")).toBeUndefined();
  expect(formNotice("Identifiant ou adresse email... Mot de passe oublié ?")).toBeUndefined();
});

it("ignore les alertes permanentes et les réponses des requêtes antérieures",async()=>{
  const {EventEmitter}=await import("node:events");
  const notices=["Votre compte est bloqué"];
  const events=Object.assign(new EventEmitter(),{locator:()=>({allInnerTexts:async()=>[...notices],innerText:async()=>"",count:async()=>0})});
  const watch=observeSubmission(events as unknown as import("playwright-core").Page,"https://myfoncia.com/");
  const req={url:()=>"https://myfoncia.com/",resourceType:()=>"fetch"};
  events.emit("request",req);
  await watch.begin();
  events.emit("response",{request:()=>req,status:()=>403});
  expect(await watch.reason()).toContain("Aucune requête");
  events.emit("request",req);
  events.emit("response",{request:()=>req,status:()=>503});
  expect(await watch.reason()).toContain("503");
  notices.push("Votre mot de passe a expiré");
  expect(await watch.reason()).toContain("renouvellement");
});

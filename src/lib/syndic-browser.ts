import {downloadAnnualGroup} from "./syndic-archive";
import {observeSubmission} from "./syndic-form";
import chromium from "@sparticuz/chromium";
import {chromium as engine,type Page,type ElementHandle,type Download,type Route} from "playwright-core";
import {readPdfText} from "./document-fulltext";
import {allowsPortalApi,allowedOrigins,acceptsUrl,matchesReference,relevant} from "./syndic-automatic";
import {isBankDocument} from "./bank-document";

export class Pause extends Error {}
type Access={portalUrl:string;login:string;password:string;reference:string};
const administra="https://administra-immo.crypto-extranet.com/connexion";
const powimo="https://sqhndf.monespaceclient.immo/";
const foncia="https://myfoncia.com/";
const accounts=/sélectionner un compte|choisir un compte/i;

async function selectPowimo(page:Page,reference:string,beforeLogin:()=>Promise<void>){
  const cards=page.locator('main a[href]:visible,main button:visible,main [role=button]:visible,main [role=option]:visible');
  await cards.first().waitFor({timeout:10000}).catch(()=>{});
  if(!await page.getByText(accounts).filter({visible:true}).first().isVisible())return;
  const labels=await cards.allInnerTexts();
  if(!labels.length)throw new Pause("Powimo ne propose aucun compte. Vérifiez le rattachement de la copropriété auprès de Citya Nord de France.");
  const candidates=(values:string[])=>values.filter(l=>matchesReference(l,reference)&&/copropri[ée]taire/i.test(l)&&!/locataire|bailleur/i.test(l));
  const matches=candidates(labels);
  if(matches.length!==1)throw new Pause("Powimo ne présente pas de compte copropriétaire unique pour cette référence. Vérifiez la référence de l’immeuble.");
  await beforeLogin();
  await page.waitForTimeout(600);
  const updated=await cards.allInnerTexts();
  if(candidates(updated).length!==1||!updated.includes(matches[0]!))throw new Pause("Liste des comptes Powimo modifiée.");
  const choice=cards.nth(updated.indexOf(matches[0]!));
  if(await choice.innerText()!==matches[0]||new URL(page.url()).origin!==new URL(powimo).origin)
    throw new Pause("Choix de compte Powimo modifié. Vérifiez la copropriété.");
  await choice.click();
}

const section=/^(?:mes |les |vos )?(?:documents(?: privés| personnels| comptables| de la copropriété)?|décomptes|charges|justificatifs|appels de fonds)$/i;
const challenge=/captcha|code (?:de |à )?(?:sécurité|vérification|usage unique)|authentification (?:à deux|forte)|confirmez votre identité/i;

// En environnement serveur, Chromium peut ne pas distribuer les frappes à
// la fenêtre. Ne compléter que le même champ vide, modifiable et autorisé.
async function completeEmptyInput(field:ElementHandle,value:string,secret:boolean,origins:string[]){
  if(await field.inputValue()!=="")return;
  await field.evaluate((node,{value,secret,origins})=>{
    const invalid=()=>!origins.includes(location.origin)||window!==window.top||!(node instanceof HTMLInputElement)||
      !node.isConnected||node.disabled||node.readOnly||node.value!==""||!node.getClientRects().length||
      (secret?node.type!=="password":!["email","text"].includes(node.type))||
      (node.maxLength>=0&&value.length>node.maxLength);
    if(invalid()||!(node instanceof HTMLInputElement))return;
    const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set;
    if(!setter)return;
    node.focus();
    if(document.activeElement!==node||invalid())return;
    setter.call(node,value);
    node.dispatchEvent(new Event("input",{bubbles:true}));
    node.dispatchEvent(new Event("change",{bubbles:true}));
    node.blur();
  },{value,secret,origins});
}

const adminFolder=/^\s*(?:dossier\s*[:–-]?\s*)?appels?\s+de\s+fonds(?:\s*(?:\(\d+\)|\d+))?\s*$/i;
const adminDocs=/^\s*(?:(?:mes|vos|les)\s+)?documents(?:\s+(?:privés|personnels|comptables|de la copropriété))?(?:\s*\(\d+\))?\s*$/i;
function adminControl(page:Page,name:RegExp){
  const control=page.getByRole("button",{name}).or(page.getByRole("link",{name}))
    .or(page.getByRole("treeitem",{name})).or(page.getByRole("menuitem",{name}))
    .or(page.getByRole("tab",{name})).or(page.getByTitle(name));
  return control.or(page.getByText(name)).filter({visible:true}).first();
}
const adminPane="app-documents#documents";
function adminCalls(page:Page){
  const cards=page.locator(adminPane+" mat-card.dossier-card:visible")
    .filter({has:page.locator("mat-card-title").filter({hasText:adminFolder})});
  // Le titre peut ne pas avoir de boîte visible. Cliquer sur la carte qui le porte.
  return cards.or(adminControl(page,adminFolder)).first();
}
async function adminState(page:Page){
  const pane=page.locator(adminPane);
  if(await pane.count()===1){
    const cards=await pane.locator("mat-card.dossier-card").count();
    if(cards)return "Documents · "+cards+" dossiers sans carte Appels de fonds reconnue";
    if(await pane.locator("mat-expansion-panel").count())return "Documents · vue par années déjà ouverte";
    if(await pane.getByText(/aucun document|aucun dossier/i).count())return "Documents · aucun document publié";
    return "Documents · section chargée sans carte ni liste";
  }
  if(await page.locator("input[type=password]:visible").count())return "formulaire toujours affiché";
  const text=(await page.locator("body").innerText()).trim();
  if(/choisi(?:r|ssez)|sélectionne(?:r|z)/i.test(text)&&/profil|compte|espace|immeuble/i.test(text))return "choix de compte ou d’espace requis";
  if(await page.locator("dialog:visible,[role=dialog]:visible,.modal:visible").count())return "fenêtre de dialogue à vérifier sur le portail";
  if(await page.locator("iframe:visible").count())return "espace intégré non reconnu";
  if(!text)return "page vide après connexion";
  if(/appels?\s+de\s+fonds/i.test(text))return "intitulé des appels présent mais commande non reconnue";
  if(await adminControl(page,adminDocs).isVisible())return "menu Documents visible sans dossier Appels de fonds";
  if(/documents/i.test(text))return "mention de documents sans menu reconnu";

  if(/erreur|indisponible/i.test(text))return "erreur affichée par le portail";
  return new URL(page.url()).pathname.startsWith("/xnet")?"accueil sans rubrique Documents":"accueil non atteint";
}
async function revealAdministra(page:Page,check:()=>Promise<void>){
  const folder=adminCalls(page);
  const documents=adminControl(page,adminDocs);
  const space=page.getByRole("link",{name:/^(?:mon )?espace copropriétaire$/i}).or(page.getByRole("button",{name:/^(?:mon )?espace copropriétaire$/i}));
  const toggle=page.getByRole("button",{name:/^(?:ouvrir (?:le )?)?menu(?: principal| de navigation)?$/i})
    .or(page.locator("button:has(.fa-bars)")).filter({visible:true});
  // Le menu peut être rendu après l’accueil. Attendre la prochaine commande
  // disponible après chaque changement, sans actionner deux fois un volet.
  const used=new Set<string>();
  const until=Date.now()+18000;
  while(Date.now()<until){
    await check();
    if(await folder.isVisible()||await page.locator("input[type=password]:visible").count())return;
    const heading=page.locator(adminPane+" p.titleSection").filter({hasText:adminDocs});
    if(await heading.isVisible()){
      if(!used.has("section")){
        used.add("section");
        await heading.evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));
      }
    }else if(await documents.isVisible()&&!used.has("documents")){
      used.add("documents");
      if(await documents.getAttribute("aria-expanded")!=="true"&&await documents.getAttribute("aria-selected")!=="true")
        await documents.click();
    }else if(!used.has("documents")&&!used.has("space")&&await space.count()===1&&await space.isVisible()){
      used.add("space");
      await space.click();
    }else if(!used.has("documents")&&!used.has("toggle")&&await toggle.count()===1&&await toggle.getAttribute("aria-expanded")!=="true"){
      used.add("toggle");
      await toggle.click();
    }else if(!used.size&&until-Date.now()<10000&&!(await page.locator("body").innerText()).trim())return;
    await folder.waitFor({timeout:450}).catch(()=>{});
  }
}

export function adminSocket(url:URL){
  return url.protocol==="wss:"&&url.host===new URL(administra).host&&!url.username&&!url.password;
}

// Diagnostics limités à des catégories fixes. Aucun contenu, nom de fichier ou lien.
function observeAdminPage(page:Page){
  const flags=new Set<string>();
  const context=page.context();
  context.on("weberror",()=>flags.add("erreur de rendu"));
  context.on("requestfailed",req=>{
    if(!["script","fetch","xhr","document"].includes(req.resourceType()))return;
    if(req.failure()?.errorText==="net::ERR_ABORTED")return;
    const local=acceptsUrl(req.url(),[new URL(administra).origin]);
    if(req.resourceType()==="script")flags.add(local?"script indisponible":"script externe bloqué");
    else flags.add(local?"service inaccessible":"service externe bloqué");
  });
  context.on("response",res=>{
    if(res.status()>=400&&acceptsUrl(res.url(),[new URL(administra).origin])&&
       ["script","fetch","xhr","document"].includes(res.request().resourceType()))
      flags.add("réponse HTTP "+res.status());
  });
  return ()=>[...flags].slice(0,4).join(", ");
}

async function connect(page:Page,access:Access,beforeLogin:()=>Promise<void>){
  const origins=allowedOrigins(access.portalUrl);
  const submission=observeSubmission(page,access.portalUrl);
  const diagnostics=access.portalUrl===administra?observeAdminPage(page):undefined;
  const check=async()=>{
    if(!acceptsUrl(page.url(),origins)||await page.getByText(challenge).filter({visible:true}).first().isVisible()||
      await page.locator('input[id*="captcha" i]:visible,iframe[src*="captcha"]:visible,input[autocomplete="one-time-code"]:visible').count())
      throw new Pause("Vérification demandée par le syndic ou redirection non reconnue.");
  };
  let scriptFailed=false,appError=false,apiFailed=false;
  if(access.portalUrl===foncia){
    page.on("pageerror",()=>{appError=true});
    page.on("requestfailed",req=>{
      if(req.resourceType()==="script"&&acceptsUrl(req.url(),origins))scriptFailed=true;
      if(allowsPortalApi(foncia,req.url(),req.resourceType()))apiFailed=true;
    });
    page.on("response",res=>{
      if(res.status()<400)return;
      if(res.request().resourceType()==="script"&&acceptsUrl(res.url(),origins))scriptFailed=true;
      if(allowsPortalApi(foncia,res.url(),res.request().resourceType()))apiFailed=true;
    });
  }
  const start=access.portalUrl===foncia?"https://my-foncia.fonciamillenium.net/login":access.portalUrl;
  if(!acceptsUrl(start,origins))throw new Pause("Adresse de connexion non reconnue.");
  const response=await page.goto(start,{waitUntil:"domcontentloaded"}).catch(()=>{throw new Pause("Portail inaccessible ou redirection non reconnue. Vérifiez le site du syndic.")});
  if(response&&response.status()>=400)throw new Pause(`Portail indisponible (HTTP ${response.status()}). Vérifiez l’accès au site du syndic.`);
  await check();
  const rejectCookies=page.getByRole("button",{name:/^Non merci.*sans accepter les cookies/i});
  const resolveCookies=async()=>{
    if(access.portalUrl===foncia&&await rejectCookies.isVisible())await rejectCookies.click();
  };
  const entry=page.getByRole("button",{name:/^(?:me connecter|je me connecte|se connecter|connexion)$/i})
    .or(page.getByRole("link",{name:/^(?:me connecter|je me connecte|se connecter|connexion)$/i})).first();
  const login=access.portalUrl===foncia?
    page.getByPlaceholder("Votre adresse e-mail").or(page.getByRole("textbox",{name:/e-mail|identifiant/i}))
      .or(page.locator('input:is([type=email],[autocomplete=username],[autocomplete=email],[type=text],:not([type]))')).filter({visible:true}):
    page.locator('input:is([type=email],[autocomplete=username],[type=text],:not([type])):visible');
  await login.first().or(entry).first().waitFor({timeout:15000}).catch(()=>{});
  await check();
  if(access.portalUrl===foncia){
    await rejectCookies.waitFor({timeout:2000}).catch(()=>{});
    await resolveCookies();
  }
  if(!await login.count()&&await entry.isVisible())await entry.click();
  await check();
  if(access.portalUrl===foncia&&!await login.count()&&!await page.locator("body").innerText().then(s=>s.trim())){
    // Une seule reprise sur page vide, avant toute saisie.
    await check();
    await page.goto(foncia,{waitUntil:"domcontentloaded",timeout:18000});
    await login.first().or(entry).first().waitFor({timeout:15000}).catch(()=>{});
    await check();
    await resolveCookies();
    if(!await login.count()&&await entry.isVisible())await entry.click();
  }
  await login.first().waitFor({timeout:10000}).catch(async()=>{
    await check();
    if(access.portalUrl===foncia){
      const reason=scriptFailed?"script MyFoncia non chargé":apiFailed?"service client indisponible":
        appError?"erreur de démarrage de l’application":await page.locator("iframe:visible").count()?"formulaire intégré non reconnu":
        (await page.locator("body").innerText()).trim()?"page affichée sans champ e-mail":"page vide";
      throw new Pause("MyFoncia · "+reason+". Aucun identifiant envoyé.");
    }
    throw new Pause("Champ identifiant introuvable. Vérifiez le formulaire du portail.");
  });
  await check();
  if(await login.count()!==1)throw new Pause("Formulaire de connexion non reconnu.");
  await resolveCookies();
  await beforeLogin();
  await check();
  if(access.portalUrl===foncia&&await login.getAttribute("autocomplete")==="email"&&!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(access.login.trim()))
    throw new Pause("MyFoncia attend une adresse e-mail. Modifiez l’identifiant enregistré.");
  const expected=access.login.trim();
  if(!expected||/[\r\n\t]/.test(expected))throw new Pause("Identifiant vide ou mal formaté.");
  const matchesLogin=(value:string)=>value===expected||
    (expected.includes("@")&&value.toLowerCase()===expected.toLowerCase());
  // Déclencher les événements clavier des formulaires contrôlés. Aucune nouvelle soumission.
  await page.bringToFront();
  const loginField=await login.elementHandle();
  if(!loginField)throw new Pause("Champ identifiant indisponible.");
  await login.click();
  await login.clear();
  await check();
  await login.pressSequentially(expected,{delay:25,timeout:15000});
  await login.blur();
  await check();
  await completeEmptyInput(loginField,expected,false,origins);
  const actual=await login.inputValue();
  if(!matchesLogin(actual))throw new Pause(actual?"Le portail a modifié l’identifiant. Vérifiez le format demandé.":"Le champ identifiant est resté vide. Validation interrompue par MyGestia.");
  await check();
  const password=page.locator('input[type=password]:visible');
  if(!await password.count()){
    const next=access.portalUrl===foncia?/^(vérifier l['’]identifiant|continuer|suivant|valider)$/i:/^(continuer|suivant|valider)$/i;
    await resolveCookies();
    await submission.begin();
    await page.getByRole("button",{name:next}).click();
    if(access.portalUrl===foncia){
      const option=page.getByRole("button",{name:/^(?:utiliser (?:mon |un )?mot de passe|se connecter avec (?:mon |un )?mot de passe|connexion par mot de passe)$/i});
      const problem=page.getByText(/identifiant (?:inconnu|incorrect|invalide)|adresse e-mail (?:inconnue|incorrecte|invalide)|aucun compte associé|compte (?:bloqué|verrouillé)/i).filter({visible:true}).first();
      const confirmation=page.getByText(/consultez (?:votre|vos) (?:boîte|e-mails)|code envoyé|lien de connexion envoyé/i).filter({visible:true}).first();
      await password.or(option).or(problem).or(confirmation).first().waitFor({timeout:18000}).catch(()=>{});
      await check();
      if(await problem.isVisible())throw new Pause("MyFoncia signale un problème d’identifiant ou de compte. Vérifiez l’adresse e-mail enregistrée.");
      if(await confirmation.isVisible())throw new Pause("MyFoncia demande une confirmation par e-mail. Validez-la sur le portail.");
      if(!await password.count()&&await option.count()===1)await option.click();
    }
    await password.waitFor({timeout:15000}).catch(async()=>{
      await check();
      if(access.portalUrl===foncia){
        const reason=await submission.reason();
        throw new Pause("MyFoncia · "+reason+" Aucun mot de passe envoyé.");
      }
      throw new Pause("Le portail n’a pas proposé la saisie du mot de passe après l’identifiant. Vérifiez votre accès.");
    });
  }
  await check();
  await beforeLogin();
  await check();
  if(!access.password||/[\r\n\t]/.test(access.password))throw new Pause("Mot de passe absent ou mal formaté.");
  await page.bringToFront();
  const passwordField=await password.elementHandle();
  if(!passwordField)throw new Pause("Champ mot de passe indisponible.");
  await password.click();
  await check();
  await password.clear();
  await password.pressSequentially(access.password,{delay:15,timeout:15000});
  await password.blur();
  await check();
  await completeEmptyInput(passwordField,access.password,true,origins);
  await resolveCookies();
  await check();
  if(await password.inputValue()!==access.password)
    throw new Pause("Le mot de passe n’a pas été saisi intégralement. Validation interrompue par MyGestia.");
  if(await login.count()===1&&!matchesLogin(await login.inputValue()))
    throw new Pause("L’identifiant a changé avant validation.");
  await submission.begin();
  const newWindow=access.portalUrl===administra?page.waitForEvent("popup",{timeout:12000}).catch(()=>null):null;
  const submit=page.getByRole("button",{name:/^(?:me connecter|je me connecte|se connecter|connexion|valider|accéder à mon espace|s['’]identifier)$/i});
  if(await submit.count()===1)await submit.click();
  else await page.locator('input[type=submit]:visible,button[type=submit]:visible').click();
  if(newWindow){
    const popup=await newWindow;
    if(popup){
      await popup.waitForLoadState("domcontentloaded");
      page=popup;
      await check();
    }
    await page.waitForLoadState("load",{timeout:12000}).catch(()=>{});
    await check();
    await revealAdministra(page,check);
    await check();
    const landing=new URL(page.url());
    const emptyPane=await page.locator(adminPane+" p.titleSection:visible").count()===1&&
      !await page.locator(adminPane+" mat-card,"+adminPane+" mat-expansion-panel,"+adminPane+" .row").count()&&
      !await page.locator("dialog:visible,[role=dialog]:visible,input[type=password]:visible,iframe:visible").count()&&
      !await adminCalls(page).isVisible();
    if(landing.origin===new URL(administra).origin&&/^\/xnet(?:\/|$)/.test(landing.pathname)&&
      !landing.search&&!landing.hash&&(emptyPane||(!await page.locator("form:visible,iframe:visible,input:visible,button:visible").count()&&
      !(await page.locator("body").innerText()).trim()))){
      // Une navigation GET sur l’accueil vide, jamais de nouvelle soumission du formulaire.
      await page.goto(landing.href,{waitUntil:"domcontentloaded",timeout:18000});
      await check();
      await revealAdministra(page,check);
    }
  }
  const menu=access.portalUrl===administra?adminCalls(page):page.getByText(section,{exact:true}).filter({visible:true}).first();
  if(access.portalUrl===powimo){
    const prompt=page.getByText(accounts).filter({visible:true}).first();
    await menu.or(prompt).first().waitFor({timeout:20000}).catch(()=>{});
    await check();
    if(await prompt.isVisible())await selectPowimo(page,access.reference,beforeLogin);
  }
  await menu.waitFor({timeout:20000}).catch(async()=>{
    await check();
    if(!newWindow&&await password.count())throw new Pause((access.portalUrl===powimo?"Powimo · ":"")+await submission.reason());
    if(access.portalUrl===powimo&&await page.getByText(/aucun compte|aucun espace|sélectionnez (?:un|votre) compte/i).filter({visible:true}).count())
      throw new Pause("Powimo ne propose pas de compte exploitable. Vérifiez le rattachement auprès de Citya Nord de France.");
    if(access.portalUrl===administra){
      if(!await page.locator(adminPane).count()&&await page.getByText(/espace copropri[eé]taire/i).filter({visible:true}).count())
        throw new Pause("Administra · Compte ouvert, dossier Appels de Fonds indisponible.");
      const state=await adminState(page);
      const detail=diagnostics?.();
      throw new Pause("Administra · "+state+". "+await submission.reason()+(detail?" ("+detail+")":""));
    }
    throw new Pause("Connexion ou espace documents non confirmé. Vérifiez le portail et les éventuels codes demandés.")});
  await check();
  if(await page.locator("input[type=password]:visible").count())throw new Pause("Connexion non confirmée.");
  await resolveCookies();
  if(access.portalUrl!==administra)await menu.click();
  return page;
}

const fonciaPdfs="https://fon-mil-prod-plato-prv.s3.eu-west-3.amazonaws.com";
export function fonciaFileName(header:string){
  const encoded=/filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header)?.[1];
  if(encoded){
    try{return decodeURIComponent(encoded.trim())}catch{return undefined}
  }
  const match=/(?:^|;)\s*filename\s*=\s*(?:"([^"]+)"|([^;]+))/i.exec(header);
  return (match?.[1]??match?.[2])?.trim();
}
// La barre d’actions ne correspond à aucun original individuel.
export function isFonciaGroup(label:string){
  return /^télécharger (?:tout|la sélection|(?:tous )?les (?:\d+ )?(?:documents|fichiers)(?: sélectionnés)?)(?: en zip)?$/i.test(label.trim());
}
export function unsupportedFonciaPdf(label:string,href:string){
  return !href&&/^Télécharger en PDF/i.test(label)&&!fonciaName(label);
}
export function fonciaWarning(label:string){
  const name=fonciaName(label);
  if(!name){
    const type=/^Télécharger en PDF/i.test(label)?"PDF":/excel|xlsx?/i.test(label)?"tableur":"format";
    const year=label.match(/(?:^|\D)(20\d{2})(?:\d{4})?(?!\d)/)?.[1];
    return " · "+type+" non reconnu"+(year?" "+year:"");
  }
  const kind=name.startsWith("BILAN")?"bilan":name.startsWith("SITUATION")?"situation de compte":
    name.startsWith("RGDD_N_")?"dépenses":name.startsWith("RGDD_TRAVAUX_")?"travaux":"archive";
  return " · "+kind+" "+name.match(/(?:^|\D)(20\d{2})(?:\d{4})?(?!\d)/)?.[1];
}
function fonciaName(label:string){
  const exact=/^Télécharger en PDF - ((?:RGDD[_-](?:N|TRAVAUX)[_-]|BILAN-CHARGES-|SITUATION-COMPTE-)[^/\\\x00-\x1f]{1,200})\.pdf$/i.exec(label)?.[1];
  if(exact&&/20\d{6}-20\d{6}/.test(exact)&&!isBankDocument({fileName:exact}))return exact;
  label=label.replace(/\.pdf$/i,"").replace(/^Télécharger en PDF - RGDD_(N|TRAVAUX)_(\d{8}-\d{8})(_?)/i,
    (_,kind,dates,suffix)=>"Télécharger en PDF - RGDD "+kind+" "+dates+(suffix?" ":""));
  const name=/^Télécharger en PDF - ((?:BILAN-CHARGES|SITUATION-COMPTE)-\d{8}-\d{8}|RGDD (?:N|TRAVAUX) \d{8}-\d{8}(?: [^/\\]+)?)$/i.exec(label)?.[1];
  if(!name){
    // Anciennes éditions, sans la paire de dates AAAAMMJJ-AAAAMMJJ.
    const legacy=/^Télécharger en PDF\s*[-–:]\s*([^/\\\x00-\x1f]{1,220})$/i.exec(label)?.[1]?.trim();
    if(legacy&&/(?:^|\D)20\d{2}(?:\d{4})?(?!\d)/.test(legacy)&&
      /(?:bilan|charges|rgdd|dépenses|depenses|situation[-_ ]compte|répartition|décompte)/i.test(legacy)&&
      !isBankDocument({fileName:legacy}))return legacy;
    return undefined;
  }
  return name.replace(/^RGDD (N|TRAVAUX) (\d{8}-\d{8})( ?)/i,(_,kind,dates,suffix)=>"RGDD_"+kind+"_"+dates+(suffix?"_":""));
}
export function matchesFonciaPdf(name:string|undefined,expected:string){
  if(!name)return false;
  return name===expected||name.replace(/^RGDD (N|TRAVAUX) (\d{8}-\d{8})( ?)/i,
    (_,kind,dates,suffix)=>"RGDD_"+kind+"_"+dates+(suffix?"_":""))===expected;
}
const rows='a[href]:visible,button:visible,[role=button]:visible';
const adminIcon=".row.mat-mdc-tooltip-trigger:visible i.fa-download:not([disabled]):not([aria-disabled=true])";
const adminRows=adminIcon+":visible";
async function labelAdminDownloads(page:Page){
  // Sans la police d’icônes, le <i> de la ligne peut mesurer 0 × 0.
  // Lui donner un libellé de remplacement et conserver le clic normal du navigateur.
  await page.locator(adminIcon).evaluateAll(icons=>{
    for(const icon of icons){
      if(!(icon instanceof HTMLElement))continue;
      if(icon.textContent?.trim()||icon.closest("[hidden],[inert],[disabled],[aria-disabled=true],.disabled"))continue;
      const rect=icon.getBoundingClientRect();
      if(rect.width&&rect.height)continue;
      const style=getComputedStyle(icon);
      if(style.display==="none"||style.visibility!=="visible"||style.pointerEvents==="none"||style.opacity==="0")continue;
      if(style.display==="inline")icon.style.display="inline-block";
      icon.style.minHeight="18px";
      icon.style.minWidth="18px";
      const fallback=document.createElement("span");
      fallback.style.cssText="font:14px sans-serif;display:inline-block";
      fallback.textContent="Télécharger";
      icon.append(fallback);
    }
  });
}
async function openAdministra(page:Page){
  const pane=page.locator(adminPane);
  const title=pane.locator("mat-card.dossier-card mat-card-title").filter({hasText:adminFolder,visible:true});
  if(await title.count()>1)throw new Pause("Administra · Plusieurs dossiers Appels de fonds.");
  const folder=await title.count()===1?title:adminCalls(page);
  await folder.click({timeout:12000}).catch(()=>{throw new Pause("Administra · Carte Appels de fonds non cliquable.")});
  const root=await pane.count()?pane:page;
  const years=root.getByRole("button",{name:/^20\d\d$/});
  await years.first().waitFor({timeout:18000}).catch(()=>{throw new Pause("Administra · Années de publication absentes après ouverture de la carte.")});
  const count=await years.count();
  if(count>30)throw new Pause("Nombre de rubriques Administra inattendu.");
  const lists=[];
  for(let i=0;i<count;i++){
    const year=years.nth(i);
    // Le bouton a déjà été identifié par son nom accessible. Pendant
    // l’animation Material son innerText peut rester vide ou contenir une icône.
    const panel=year.locator("xpath=ancestor::mat-expansion-panel[1]");
    const name=(await year.ariaSnapshot()).match(/button "(20\d\d)"/)?.[1];
    const label=name??"rubrique "+(i+1);
    const list=await panel.count()===1?panel.locator(adminRows):
      name?root.getByRole("region",{name,exact:true}).locator(adminRows):null;
    if(!list)throw new Pause("Administra · Panneau de publication non identifié.");
    const expanded=await year.getAttribute("aria-expanded");
    if(expanded==="false"||(expanded===null&&!await list.first().isVisible())){
      await year.scrollIntoViewIfNeeded();
      if(expanded==="false")await year.press("Enter");
      else await year.click().catch(()=>{throw new Pause("Administra · Ouverture impossible pour "+label+".")});
    }
    if(expanded!==null){
      await year.and(page.locator('[aria-expanded="true"]')).waitFor({timeout:5000}).catch(()=>{});
      if(await year.getAttribute("aria-expanded")!=="true")
        throw new Pause("Administra · Panneau "+label+" resté fermé.");
    }
    if(await panel.count()===1){
      const first=panel.locator(".row.mat-mdc-tooltip-trigger").first();
      await first.waitFor({state:"attached",timeout:5000}).catch(()=>{});
      if(await first.count())await first.evaluate(e=>e.scrollIntoView({block:"center",behavior:"instant"}));
    }
    await list.first().waitFor({timeout:2000}).catch(async()=>{
      await (await panel.count()?panel:root).locator(adminIcon).first().waitFor({state:"attached",timeout:9000}).catch(()=>{});
      await labelAdminDownloads(page);
    });
    await list.first().waitFor({timeout:4500}).catch(async()=>{
      const rows=await panel.locator(".row.mat-mdc-tooltip-trigger").count();
      const icons=await panel.locator("i.fa-download").count();
      const state=icons?await panel.locator("i.fa-download").first().evaluate(e=>{
        if(e.closest("[hidden],[inert],[disabled],[aria-disabled=true],.disabled"))return "commande inactive";
        if(!e.closest(".row")?.getBoundingClientRect().height)return "ligne sans hauteur";
        if(getComputedStyle(e).visibility!=="visible")return "contenu masqué";
        if(!e.getBoundingClientRect().width)return "icône sans largeur";
        return "commande sans surface visible";
      }):"icône absente";
      throw new Pause("Administra · "+label+" · "+rows+" ligne(s), "+icons+" icône(s), "+state+".");
    });
    await labelAdminDownloads(page);
    lists.push(list);
  }
  for(const list of lists)if(!await list.first().isVisible())
    throw new Pause("Une rubrique Administra a été refermée.");
}
async function documents(page:Page){
  if(acceptsUrl(page.url(),[new URL(administra).origin])){
    // Administra reconstruit parfois toutes les lignes après un téléchargement.
    await labelAdminDownloads(page);
    return page.locator(adminRows).evaluateAll(elements=>elements.map((e,i)=>{
      const row=e.closest(".row");
      const name=(row?.querySelector(".col-8 span")?.textContent??(row instanceof HTMLElement?row.innerText:"")).split("\n")[0]?.trim()??"";
      const call=/^(?:ch|appel)[ _-]*([1-4])[ _-]*t[ _-]*(20\d\d)(?:\.pdf)?$/i.exec(name);
      const title=call?"Appel de fonds "+call[2]+" T"+call[1]:/^apurement\b/i.test(name)&&!/charges/i.test(name)?"Charges "+name:name;
      const date=row?.textContent?.match(/\d{2}\/\d{2}\/20\d\d/)?.[0]??"";
      return {i,title,label:"Télécharger",href:"",publication:date,original:name};
    }));
  }
  return page.locator(rows).evaluateAll(elements=>elements.map((e,i)=>{
    const row=e.closest('tr,li,[role=row],article')??e.parentElement;
    const labels=[e.getAttribute("aria-label"),e.getAttribute("title"),e.textContent].map(l=>l?.trim()??"");
    const checkbox=row?.querySelector('input[type="checkbox"][aria-label]')?.getAttribute("aria-label")??"";
    const file=/^S[ée]lectionner le document - ([^/\\]{1,220})\.pdf$/i.exec(checkbox)?.[1];
    const label=file&&labels.some(l=>/^Télécharger en PDF/i.test(l))?"Télécharger en PDF - "+file+".pdf":labels.find(l=>/^Télécharger en PDF - /i.test(l))??
      labels.find(l=>/télécharger|telecharger|download/i.test(l))??labels.join(" ");
    return {i,label,title:(row?.textContent??label).replace(/\s+/g," ").trim().slice(0,200),
      href:e instanceof HTMLAnchorElement?e.href:""};
  }).filter(x=>/\.pdf(?:$|[?#])|telecharger|télécharger|download/i.test(x.href)||/telecharger|télécharger|download/i.test(x.label)));
}

async function download(page:Page,item:Awaited<ReturnType<typeof documents>>[number],origins:string[]){
  const max=20*1024*1024;
  const annual=origins.includes("https://myfoncia.com")?fonciaName(item.label):undefined;
  if(item.href && acceptsUrl(item.href,origins) && /\.pdf(?:$|[?#])/i.test(item.href)){
    if(annual&&!matchesFonciaPdf(decodeURIComponent(new URL(item.href).pathname.split("/").pop()??""),annual+".pdf"))throw Error();
    return Buffer.from(await page.evaluate(async ({url,max})=>{
      const response=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(15000)});
      if(!response.ok||!response.body)throw Error();
      const reader=response.body.getReader();
      let result="",n=0;
      for(;;){
        const {done,value}=await reader.read();
        if(done)break;
        n+=value.length;
        if(n>max){await reader.cancel();throw Error()}
        for(let i=0;i<value.length;i+=8192)result+=String.fromCharCode(...value.subarray(i,i+8192));
      }
      return btoa(result);
    },{url:item.href,max}),"base64");
  }
  const link=page.locator(origins.includes(new URL(administra).origin)?adminRows:rows).nth(item.i);
  if(annual){
    const context=page.context();
    const pattern=fonciaPdfs+"/**";
    const popups=new Set<Page>();
    const remember=(popup:Page)=>popups.add(popup);
    const expected=annual+".pdf";
    let resolvePdf!:(bytes:Buffer|null)=>void;
    const ready=new Promise<Buffer|null>(resolve=>{resolvePdf=resolve});
    const timeout=setTimeout(()=>resolvePdf(null),18000);
    // Le navigateur serveur peut fermer l’onglet PDF dès la réception du fichier.
    // Lire la réponse de la navigation autorisée une seule fois, sans redirection.
    const handler=async(route:Route)=>{
      const req=route.request();
      if(req.method()!=="GET"||!req.isNavigationRequest()||!acceptsUrl(req.url(),[fonciaPdfs]))
        return route.abort();
      try{
        const pdf=await route.fetch({maxRedirects:0,timeout:14000});
        try{
          const headers=pdf.headers();
          const name=fonciaFileName(headers["content-disposition"]??"");
          const size=Number(headers["content-length"]);
          if(pdf.status()!==200||!matchesFonciaPdf(name,expected)||!(size>0&&size<=max))throw Error();
          const bytes=await pdf.body();
          if(bytes.length!==size||bytes.toString("ascii",0,5)!=="%PDF-")throw Error();
          resolvePdf(bytes);
        }finally{await pdf.dispose()}
      }catch{resolvePdf(null)}
      await route.fulfill({status:204}).catch(()=>{});
    };
    const direct=(file:Download)=>{
      if(matchesFonciaPdf(file.suggestedFilename(),expected)&&acceptsUrl(file.url(),[...origins,fonciaPdfs]))
        void readDownload(file,max).then(resolvePdf,()=>resolvePdf(null));
    };
    await context.route(pattern,handler);
    page.on("popup",remember);
    page.on("download",direct);
    try{
      await link.click();
      const bytes=await ready;
      if(!bytes)throw Error();
      return bytes;
    }finally{
      clearTimeout(timeout);
      page.off("popup",remember);
      page.off("download",direct);
      await context.unroute(pattern,handler);
      for(const popup of popups)await popup.close().catch(()=>{});
    }
  }
  if(!/^(?:télécharger|telecharger|download)(?: (?:le )?(?:document|pdf|fichier))?$/i.test(item.label))throw Error();
  const [file]=await Promise.all([page.waitForEvent("download",{timeout:12000}),link.click()]);
  return readDownload(file,max);
}

async function readDownload(file:Download,max:number){
  try{
    const chunks:Buffer[]=[];
    let size=0;
    for await(const chunk of await file.createReadStream()){
      size+=chunk.length;
      if(size>max)throw Error();
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }finally{await file.delete()}
}

export async function browse(access:Access,start:number,position:number,beforeLogin:()=>Promise<void>,
  store:(name:string,bytes:Buffer,text:string)=>Promise<void>,checkpoint:(page:number,position:number)=>Promise<void>,testOnly=false,
  onSkip?:(reason:string)=>void){
  const origins=allowedOrigins(access.portalUrl);
  if(!origins.length)throw new Pause("Portail non pris en charge.");
  const browser=await engine.launch({executablePath:await chromium.executablePath(),
    args:chromium.args.filter(a=>!a.includes("disable-web-security")&&!a.includes("ignore-certificate")&&!a.includes("disable-site-isolation")&&!a.includes("allow-running-insecure-content")),
    headless:true,env:{HOME:"/tmp",TMPDIR:"/tmp",LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH??""}});
  const stop=setTimeout(()=>void browser.close().catch(()=>{}),195000);
  const deadline=Date.now()+150000;
  try{
    const context=await browser.newContext({viewport:{width:1600,height:1000},serviceWorkers:"block",locale:"fr-FR",...(access.portalUrl===administra?{timezoneId:"Europe/Paris"}:{})});
    await context.route("**/*",route=>{
      const req=route.request();
      const pdf=access.portalUrl==="https://myfoncia.com/"&&req.method()==="GET"&&
        req.isNavigationRequest()&&acceptsUrl(req.url(),[fonciaPdfs]);
      const api=!req.isNavigationRequest()&&allowsPortalApi(access.portalUrl,req.url(),req.resourceType());
      return pdf||api||acceptsUrl(req.url(),origins)?route.continue():route.abort();
    });
    // Seul le portail Administra peut actualiser son propre espace en temps réel.
    await context.routeWebSocket(url=>access.portalUrl!==administra||!adminSocket(url),socket=>socket.close());
    let page=await context.newPage();
    page.setDefaultTimeout(10000);
    page=await connect(page,access,beforeLogin).catch(error=>{
      if(error instanceof Pause)throw error;
      throw new Pause("Connexion interrompue au niveau du formulaire du syndic. Vérifiez les étapes de connexion.");
    });
    if(access.portalUrl===administra)await openAdministra(page).catch(error=>{
      if(error instanceof Pause)throw error;
      throw new Pause("Administra · Lecture des années interrompue.");
    });
    if(testOnly)return {more:false,skipped:0,seen:0};
    let expenseList:(()=>Promise<void>)|undefined;
    if(access.portalUrl===foncia){
      const annual=page.getByRole("link",{name:"Lien vers les documents bilan annuel des charges"});
      const expenses=page.getByRole("link",{name:/relevé général des dépenses/i});
      await Promise.all([annual,expenses].map(link=>link.waitFor({timeout:5000}).catch(()=>{})));
      if(await annual.isVisible()||await expenses.isVisible()){
        if(await expenses.isVisible()){
          const href=await expenses.getAttribute("href");
          const target=href&&!href.startsWith("#")?new URL(href,page.url()).href:null;
          if(target&&!acceptsUrl(target,origins))throw new Pause("Adresse de relevé Foncia non reconnue.");
          expenseList=async()=>{
            if(target){
              await page.goto(target,{waitUntil:"domcontentloaded"});
            }else{
              if(!await expenses.isVisible()){
                const back=page.getByRole("link",{name:/^Retour à mes documents$/i});
                if(await back.isVisible())await back.click();
                else await page.getByRole("link",{name:"Mes documents",exact:true}).click();
              }
              await expenses.waitFor();
              if(!acceptsUrl(page.url(),origins))throw new Pause("Sommaire Foncia non reconnu.");
              await expenses.click();
              await Promise.any([
                expenses.waitFor({state:"hidden"}),
                page.getByRole("button",{name:/^Télécharger en PDF - RGDD/i}).first().waitFor(),
                page.getByRole("heading",{level:2,name:/relevé général des dépenses/i}).first().waitFor()
              ]);
            }
            if(!acceptsUrl(page.url(),origins))throw new Pause("Relevé Foncia non reconnu.");
          };
        }
        if(start<=100&&await annual.isVisible())await annual.click();
        else if(expenseList){
          await expenseList();
          expenseList=undefined;
          if(start<=100){start=101;position=0}
        }else throw new Pause("Rubrique des dépenses indisponible. Vérifiez les documents Foncia.");
      }
    }
    // Pages 1 à 100 pour les bilans, 101 à 200 pour les relevés.
    let read=0,skipped=0,seen=0;
    let failed=false;
    const advance=async(n:number,i:number)=>{if(!failed)await checkpoint(n,i)};
    for(let n=start>100?101:1;n<=200;n++){
      if(Date.now()>deadline)throw new Pause("Pagination trop lente. Contrôle requis.");
      let items=await documents(page);
      for(let attempt=0;!items.length&&attempt<20;attempt++){
        await page.waitForTimeout(300);
        items=await documents(page);
      }
      if(!items.length&&expenseList&&await page.getByText(/aucun (?:document|bilan)|pas de document/i).first().isVisible()){
        await expenseList();
        expenseList=undefined;
        await advance(101,0);
        n=100;
        continue;
      }
      if(!items.length)throw new Pause("Aucune liste de PDF reconnue. Vérifiez la rubrique Documents du portail.");
      if(n>=start){
        let batch=new Map<string,Buffer>();
        let attemptedUntil=-1;
        for(let i=n===start?position:0;i<items.length;i++){
          if(Date.now()>deadline||read>=15)return {more:true,skipped,seen};
          const item=items[i]!;
          const annualName=access.portalUrl===foncia?fonciaName(item.label):undefined;
          if(access.portalUrl===foncia&&isFonciaGroup(item.label)){
            await advance(n,i+1);
            continue;
          }
          if((annualName||relevant(item.title))&&!isBankDocument({fileName:item.title})){
            seen++;
            // Sans nom vérifiable ni lien direct, le bouton ne peut pas être associé
            // à un original. Signaler chaque ligne, puis poursuivre les autres exercices.
            if(access.portalUrl===foncia&&unsupportedFonciaPdf(item.label,item.href)){
              skipped++;
              onSkip?.("À vérifier sur MyFoncia"+fonciaWarning(item.label));
              await advance(n,i+1);
              continue;
            }
            if(access.portalUrl===foncia&&!annualName&&/^Télécharger en (?:Excel|XLSX?|CSV)\b/i.test(item.label)){
              skipped++;
              onSkip?.("Tableur hors collecte PDF");
              await advance(n,i+1);
              continue;
            }
            if(access.portalUrl===administra){
              let stable=false;
              for(let attempt=0;attempt<8;attempt++){
                const current=await documents(page);
                if(current.length===items.length&&JSON.stringify(current[i])===JSON.stringify(item)){
                  stable=true;
                  break;
                }
                await page.waitForTimeout(500);
              }
              if(!stable)throw new Pause("Administra · La liste des publications a changé. Vérifiez les années et les pièces.");
            }else if(JSON.stringify((await documents(page))[i])!==JSON.stringify(item))throw new Pause("La liste du syndic a changé.");
            read++;
            if(annualName&&i>=attemptedUntil){
              batch.clear();
              const group=items.slice(i,i+Math.min(5,16-read)).map(row=>fonciaName(row.label));
              const names:string[]=[];
              for(const name of group){
                if(!name)break;
                names.push(name+".pdf");
              }
              // Isoler les archives défectueuses et éviter un fichier seul en fin de liste.
              if(names.length>=4)names.length=2;
              attemptedUntil=i+names.length;
              if(names.length>=2){
                batch=await downloadAnnualGroup(page,names).catch(()=>new Map<string,Buffer>());
                if(JSON.stringify((await documents(page))[i])!==JSON.stringify(item))throw new Pause("La liste du syndic a changé.");
              }
            }
            const bytes=(annualName?batch.get(annualName+".pdf"):undefined)??await download(page,item,origins).catch(()=>null);
            if(!acceptsUrl(page.url(),origins)||await page.locator("input[type=password]:visible").count())
              throw new Pause("Connexion interrompue.");
            const text=bytes?.subarray(0,5).toString()==="%PDF-"?await readPdfText(bytes,{timeoutMs:10000}).catch(()=>""):"";
            if(bytes&&matchesReference(text,access.reference)){
              const name=annualName?annualName+".pdf":item.title.replace(/[\\/\x00-\x1f]/g," ").replace(/\.pdf$/i,"").trim()+".pdf";
              await store(name,bytes,text);
            }else {
              skipped++;
              if(!bytes)failed=true;
              const reason=!bytes?"Téléchargement impossible":!text?"PDF illisible ou sans texte":"Référence non confirmée";
              onSkip?.(reason+(access.portalUrl===foncia?fonciaWarning(item.label):""));
            }
          }
          await advance(n,i+1);
        }
      }
      const next=page.getByRole("button",{name:/^(?:page )?suivante?$/i}).or(page.getByRole("link",{name:/^(?:page )?suivante?$/i})).first();
      if(!await next.isVisible()||!await next.isEnabled()){
        if(expenseList){
          await expenseList();
          expenseList=undefined;
          await advance(101,0);
          n=100;
          continue;
        }
        if(n<start)throw new Pause("Pagination modifiée. Relancez la collecte.");
        return {more:false,skipped,seen};
      }
      if(n===100||n===200)throw new Pause("Plus de 100 pages dans cette rubrique.");
      await next.click();
      let advanced=false;
      for(let attempt=0;attempt<30;attempt++){
        await page.waitForTimeout(200);
        const after=await documents(page);
        if(after.length&&JSON.stringify(items)!==JSON.stringify(after)){advanced=true;break}
      }
      if(!advanced)throw new Pause("Page suivante non confirmée.");
      if(n>=start)await advance(n+1,0);
    }
    throw new Pause("Plus de 100 pages. Contrôle du portail requis.");
  }finally{clearTimeout(stop);await browser.close()}
}

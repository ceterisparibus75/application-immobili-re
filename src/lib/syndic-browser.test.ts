// @vitest-environment node
import {it,expect,vi} from "vitest";
import {chromium} from "playwright-core";
import {browse,adminSocket,unsupportedFonciaPdf,isFonciaGroup,fonciaWarning,fonciaFileName,matchesFonciaPdf} from "./syndic-browser";
vi.mock("@sparticuz/chromium",()=>({default:{args:[],executablePath:async()=>""}}));
vi.mock("./document-fulltext",()=>({readPdfText:async(b:Buffer)=>b.toString()}));

it.skipIf(!process.env.SYNDIC_BROWSER_TEST).each([true,false])("teste sans téléchargement ou parcourt deux pages locales (test seul %s)",async(testOnly)=>{
  let downloads=0;
  const browser=await chromium.launch({executablePath:chromium.executablePath(),headless:true});
  const context=await browser.newContext();
  const page=await context.newPage();
  const noKeys=testOnly?'<script>document.addEventListener("beforeinput",event=>event.preventDefault());document.addEventListener("keydown",event=>event.preventDefault());document.addEventListener("input",event=>event.target.dataset.key=1,true)</script>':"";
  const home=noKeys+'<input type="email" onblur="this.value=this.value.toLowerCase()" onpaste="event.preventDefault()" onkeydown="this.dataset.key=1" oninput="if(!this.dataset.key)this.value=String()"><input type="password" onkeydown="this.dataset.key=1" oninput="if(!this.dataset.key)this.value=String()"><button type="submit" onclick="if(document.querySelector(\'input[type=email]\').value===\'demo@example.org\'&&document.querySelector(\'input[type=password]\').value===\'Tést!42\')location.href=\'/menu\'">Connexion</button>';
  const routes:Record<string,string>={
    "/login":home,"/menu":'<a href="/docs">Mes documents</a>',
    "/docs":'<li><a href="/1.pdf">Décompte 2024</a></li><li><a href="/2.pdf">Facture eau</a></li><a href="/more">Suivant</a>',
    "/more":'<li><a href="/3.pdf">Décompte 2025</a></li>',
    "/1.pdf":"%PDF-1.7 Autre immeuble 555555","/2.pdf":"Erreur","/3.pdf":"%PDF-1.7 copropriété 123456"
  };
  page.on("request",r=>{if(r.url().endsWith(".pdf"))downloads++});
  await page.route("**/*",route=>route.fulfill({contentType:"text/html; charset=utf-8",body:routes[new URL(route.request().url()).pathname]??""}));
  vi.spyOn(chromium,"launch").mockResolvedValue(browser);
  vi.spyOn(browser,"newContext").mockResolvedValue(context);
  vi.spyOn(context,"newPage").mockResolvedValue(page);
  const store=vi.fn(async()=>{});
  try{
    const result=await browse({portalUrl:"https://myfoncia.com/",login:"Demo@example.org",password:"Tést!42",reference:"123456"},
      1,0,async()=>{},store,async()=>{},testOnly);
    if(testOnly){
      expect(downloads).toBe(0);
      expect(store).not.toHaveBeenCalled();
      expect(result.seen).toBe(0);
      return;
    }
    expect(result).toEqual({more:false,seen:3,skipped:2});
    expect(store).toHaveBeenCalledTimes(1);
    expect(store).toHaveBeenCalledWith("Décompte 2025.pdf",expect.anything(),expect.anything());
  }finally{vi.restoreAllMocks();await browser.close()}
},45000);

it.skipIf(!process.env.SYNDIC_BROWSER_TEST).each(["interne","option","invalide","foncia","lens","vide","ambigu","role","sansBilan","reprise"])("parcours du syndic %s sans réseau",async(scenario)=>{
  const browser=await chromium.launch({executablePath:chromium.executablePath(),headless:true});
  const context=await browser.newContext();
  const page=await context.newPage();
  const foncia=["interne","option","invalide","foncia","sansBilan","reprise"].includes(scenario);
  const portalUrl=foncia?"https://myfoncia.com/":"https://sqhndf.monespaceclient.immo/";
  const login=foncia?"https://my-foncia.fonciamillenium.net":"https://auth.monespaceclient.immo";
  const cards='<a href="/menu">Copropriétaire 13 bis route de Béthune</a>';
  const routes:Record<string,string>={
    "/":'<a href="'+login+'/login">Connexion</a>',
    "/login":foncia?'<input type="text"><a href="/pass" role="button">VÉRIFIER L’IDENTIFIANT</a>':
      '<input type="text"><input type="password"><a role="button" href="'+portalUrl+'accounts">Se connecter</a>',
    "/pass":scenario==="option"?'<a href="/password" role="button">Utiliser mon mot de passe</a>':
      scenario==="invalide"?"Identifiant inconnu":'<input type="password"><a role="button" href="/menu">Connexion</a>',
    "/password":'<input type="password"><a role="button" href="/menu">Connexion</a>',
    "/accounts":'<div hidden>Sélectionner un compte</div><main><h1>Bienvenue sur votre espace client, merci de sélectionner un compte</h1>'+
      (scenario==="vide"?"":scenario==="role"?cards.replace("Copropriétaire","Autre"):cards+(scenario==="ambigu"?cards:'<a href="/wrong">Copropriétaire 53 boulevard Artois</a>'))+'</main>',
    "/menu":'<a href="/docs">Mes documents</a>',
    "/docs":scenario==="interne"?`<a href="/annual">Lien vers les documents bilan annuel des charges</a><span role="link" onclick="location.href='/expenses'">Relevé général des dépenses</span>`:foncia?'<a href="/annual">Lien vers les documents bilan annuel des charges</a><a href="/expenses">Relevé général des dépenses</a>':'<a href="/file.pdf">Décompte 2025</a>',
    "/annual":scenario==="interne"?'<a href="/docs">Retour à mes documents</a><a href="/file.pdf">Bilan de charges 2025</a>':scenario==="sansBilan"?"Aucun document":'<a href="/file.pdf">Bilan de charges 2025</a>',
    "/expenses":'<a href="/other.pdf">RGDD N 2025</a>',
    "/file.pdf":"%PDF-1.7 13 bis route de Béthune",
    "/other.pdf":"%PDF-1.7 Dépenses 13 bis route de Béthune"
  };
  await page.route("**/*",route=>route.fulfill({contentType:"text/html; charset=utf-8",body:routes[new URL(route.request().url()).pathname]??""}));
  vi.spyOn(chromium,"launch").mockResolvedValue(browser);
  vi.spyOn(browser,"newContext").mockResolvedValue(context);
  vi.spyOn(context,"newPage").mockResolvedValue(page);
  const store=vi.fn(async()=>{});
  try{
    const run=browse({portalUrl,login:"fictif",password:"fictif",reference:"13 bis route de Bethune"},scenario==="reprise"?101:1,0,async()=>{},store,async()=>{});
    if(scenario==="invalide"){
      await expect(run).rejects.toThrow("problème d’identifiant");
      expect(store).not.toHaveBeenCalled();
    }else if(scenario==="vide"||scenario==="ambigu"||scenario==="role"){
      await expect(run).rejects.toThrow(scenario==="vide"?"aucun compte":"unique");
      expect(store).not.toHaveBeenCalled();
    }else{
      expect((await run).skipped).toBe(0);
      expect(store).toHaveBeenCalledTimes(scenario==="foncia"||scenario==="interne"||scenario==="option"?2:1);
    }
  }finally{vi.restoreAllMocks();await browser.close()}
},45000);

it.skipIf(!process.env.SYNDIC_BROWSER_TEST).each([true,false])("Administra ouvre les publications 2026 pour trouver un apurement 2025 (nouvel onglet %s)",async(popup)=>{
  const browser=await chromium.launch({executablePath:chromium.executablePath(),headless:true});
  const context=await browser.newContext();
  const page=await context.newPage();
  const routes:Record<string,string>={
    "/connexion":`<input type="text"><input type="password"><button onclick="${popup?"window.open('/xnet')":"location.href='/xnet'"}">S'identifier</button>`,
    "/xnet":'<a href="/space">Mon espace copropriétaire</a>',
    "/space":popup?`<button aria-label="Ouvrir le menu" onclick="document.querySelector('nav').hidden=false">☰</button>
    <nav hidden><button aria-label="Mes documents" onclick="document.querySelector('a').hidden=false">📂</button>
    <a hidden href="/docs" title="Appels de fonds (2)">📄</a></nav>`:`<div style="height:2000px">ACCUEIL FINANCES DOCUMENTS</div>
    <app-documents id="documents"><p class="titleSection">DOCUMENTS</p>
    <mat-card class="dossier-card" style="display:block" onclick="location.href='/docs'" hidden>
    <mat-card-title style="display:contents">Appels de Fonds</mat-card-title><span>10 Fichiers</span></mat-card>
    </app-documents><script>const card=document.querySelector('mat-card');card.style.display='none';
    window.addEventListener("scroll",()=>{card.hidden=false;card.style.display="block"})</script>`,
    "/docs":`<app-documents id="documents"><mat-expansion-panel style="display:block"><button aria-label="2026" aria-expanded="false" onclick="this.setAttribute('aria-expanded','true');document.querySelector('section').hidden=false">▸</button>
    <section hidden><div class="row mat-mdc-tooltip-trigger"><div>Apurement de Charges 2025</div><div>30/07/2026</div>
    <a download="document.pdf" onclick="setTimeout(()=>{document.querySelectorAll('i.fa-download').forEach(el=>{el.textContent='';el.style.cssText='font-size:0'})},0)" href="data:application/pdf;base64,JVBERi0xLjcgMTIzNDU2"><i class="iconDL fas fa-download" style="font-size:0"><!-- icône --></i></a></div></section>
    </mat-expansion-panel><button aria-label="2025" onclick="document.getElementById('older').hidden=false">▸</button>
    <section id="older" aria-label="2025" hidden><div class="row mat-mdc-tooltip-trigger"><div>Ch 3T 2025.pdf</div><div>13/06/2025</div>
    <a download="Ch3t2025.pdf" href="data:application/pdf;base64,JVBERi0xLjcgMTIzNDU2"><i class="iconDL fas fa-download" style="font-size:0"><!-- icône --></i></a></div></section></app-documents>`
  };
  let landings=0,logins=0;
  const registration=await context.route("**/*",route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==="/connexion")logins++;
    if(path==="/xnet"&&++landings===1&&!popup)return route.fulfill({contentType:"text/html",body:"<body></body>"});
    if(!routes[path])return route.abort();
    return route.fulfill({contentType:"text/html; charset=utf-8",body:routes[path]??""});
  });
  vi.spyOn(context,"route").mockResolvedValue(registration);
  vi.spyOn(chromium,"launch").mockResolvedValue(browser);
  vi.spyOn(browser,"newContext").mockResolvedValue(context);
  vi.spyOn(context,"newPage").mockResolvedValue(page);
  const store=vi.fn(async()=>{});
  try{
    const result=await browse({portalUrl:"https://administra-immo.crypto-extranet.com/connexion",login:"demo",password:"test",reference:"123456"},1,0,async()=>{},store,async()=>{});
    expect(logins).toBe(1);
    expect(landings).toBe(popup?1:2);
    expect(result).toMatchObject({skipped:0,seen:2});
    expect(store).toHaveBeenCalledWith("Appel de fonds 2025 T3.pdf",expect.any(Buffer),expect.any(String));
    expect(store).toHaveBeenCalledWith("Apurement de Charges 2025.pdf",expect.any(Buffer),expect.any(String));
  }finally{vi.restoreAllMocks();await browser.close()}
},45000);

it("reconnaît exactement le fichier annoncé par Foncia",()=>{
  expect(matchesFonciaPdf("RGDD N 20250101-20251231.pdf","RGDD_N_20250101-20251231.pdf")).toBe(true);
  expect(matchesFonciaPdf("RGDD N 20240101-20241231.pdf","RGDD_N_20250101-20251231.pdf")).toBe(false);
  expect(fonciaFileName('inline; filename="BILAN-CHARGES-20250101-20251231.pdf"')).toBe("BILAN-CHARGES-20250101-20251231.pdf");
  expect(fonciaFileName("attachment; filename*=UTF-8''RGDD%20N.pdf")).toBe("RGDD N.pdf");
  expect(fonciaFileName("attachment; filename*=UTF-8''%ZZ")).toBeUndefined();
  expect(fonciaFileName('inline; filename="autre.pdf"')).not.toBe("BILAN-CHARGES-20250101-20251231.pdf");
});

import JSZip from "jszip";
import {annualPdfs} from "./syndic-archive";
it("vérifie chaque PDF Foncia indépendamment de l’ordre du ZIP",async()=>{
  const names=["BILAN-CHARGES-20250101-20251231.pdf","SITUATION-COMPTE-20250101-20251231.pdf"];
  const zip=new JSZip();
  for(const name of names)zip.file(name,"%PDF-1.7 "+name);
  const bytes=await zip.generateAsync({type:"nodebuffer"});
  const result=await annualPdfs(bytes,[...names].reverse());
  for(const name of names)expect(result.get(name)?.toString()).toBe("%PDF-1.7 "+name);
  await expect(annualPdfs(bytes,[names[0]!])).rejects.toThrow();
  zip.file(names[1]!,"HTML");
  await expect(annualPdfs(await zip.generateAsync({type:"nodebuffer"}),names)).rejects.toThrow();
});

it("limite le diagnostic Foncia au type et à l’exercice",()=>{
  expect(fonciaWarning("Télécharger en PDF - RGDD_TRAVAUX_20250101-20251231_FAÇADE.pdf")).toBe(" · travaux 2025");
  expect(fonciaWarning("Télécharger en PDF - BILAN-CHARGES-20240101-20241231.pdf")).toBe(" · bilan 2024");
  expect(fonciaWarning("données privées")).toBe(" · format non reconnu");
});

it("distingue la sélection des PDF individuels et reconnaît les suffixes Foncia",()=>{
  expect(isFonciaGroup("Télécharger les 4 documents")).toBe(true);
  expect(isFonciaGroup("Télécharger en PDF - BILAN-CHARGES-20240101-20241231.pdf")).toBe(false);
  expect(fonciaWarning("Télécharger en PDF - BILAN-CHARGES-20240101-20241231_BAT-A.pdf")).toBe(" · bilan 2024");
});

it("reconnaît les anciens bilans sans étendre les noms aux autres fichiers",()=>{
  expect(fonciaWarning("Télécharger en PDF - Bilan des charges 2019.pdf")).toBe(" · archive 2019");
  expect(fonciaWarning("Télécharger en PDF - divers 2019.pdf")).toBe(" · PDF non reconnu 2019");
  expect(fonciaWarning("Télécharger en PDF - ../charges 2021.pdf")).toBe(" · PDF non reconnu 2021");
});

it("distingue un format non pris en charge d’un PDF téléchargeable",()=>{
  expect(unsupportedFonciaPdf("Télécharger en PDF - divers 2019","")).toBe(true);
  expect(unsupportedFonciaPdf("Télécharger en PDF - divers 2019","/2019.pdf")).toBe(false);
  expect(unsupportedFonciaPdf("Télécharger en PDF - Bilan des charges 2019","")).toBe(false);
  expect(unsupportedFonciaPdf("Télécharger en PDF - BILAN-CHARGES-20250101-20251231","")).toBe(false);
});

it("réserve les mises à jour en temps réel au seul hôte Administra sur WSS",()=>{
  expect(adminSocket(new URL("wss://administra-immo.crypto-extranet.com/"))).toBe(true);
  for(const url of ["ws://administra-immo.crypto-extranet.com/","wss://autre.crypto-extranet.com/",
    "wss://administra-immo.crypto-extranet.com:8443/","wss://administra-immo.crypto-extranet.com.example.org/"])
    expect(adminSocket(new URL(url))).toBe(false);
});

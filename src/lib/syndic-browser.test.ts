// @vitest-environment node
import {it,expect,vi} from "vitest";
import {chromium} from "playwright-core";
import {browse} from "./syndic-browser";
vi.mock("@sparticuz/chromium",()=>({default:{args:[],executablePath:async()=>""}}));
vi.mock("./document-fulltext",()=>({readPdfText:async(b:Buffer)=>b.toString()}));

it.skipIf(!process.env.SYNDIC_BROWSER_TEST).each([true,false])("teste sans téléchargement ou parcourt deux pages locales (test seul %s)",async(testOnly)=>{
  let downloads=0;
  const browser=await chromium.launch({executablePath:chromium.executablePath(),headless:true});
  const context=await browser.newContext();
  const page=await context.newPage();
  const home='<input type="email"><input type="password"><button type="submit" onclick="location.href=\'/menu\'">Connexion</button>';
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
    const result=await browse({portalUrl:"https://myfoncia.com/",login:"demo@example.org",password:"test",reference:"123456"},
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

it.skipIf(!process.env.SYNDIC_BROWSER_TEST).each(["option","invalide","foncia","lens","vide","ambigu","role","sansBilan","reprise"])("parcours du syndic %s sans réseau",async(scenario)=>{
  const browser=await chromium.launch({executablePath:chromium.executablePath(),headless:true});
  const context=await browser.newContext();
  const page=await context.newPage();
  const foncia=["option","invalide","foncia","sansBilan","reprise"].includes(scenario);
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
    "/docs":foncia?'<a href="/annual">Lien vers les documents bilan annuel des charges</a><a href="/expenses">Relevé général des dépenses</a>':'<a href="/file.pdf">Décompte 2025</a>',
    "/annual":scenario==="sansBilan"?"Aucun document":'<a href="/file.pdf">Bilan de charges 2025</a>',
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
      expect(store).toHaveBeenCalledTimes(scenario==="foncia"||scenario==="option"?2:1);
    }
  }finally{vi.restoreAllMocks();await browser.close()}
},45000);

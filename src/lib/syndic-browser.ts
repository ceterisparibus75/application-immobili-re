import chromium from "@sparticuz/chromium";
import {chromium as engine,type Page} from "playwright-core";
import {readPdfText} from "./document-fulltext";
import {allowedOrigins,acceptsUrl,matchesReference,relevant} from "./syndic-automatic";
import {isBankDocument} from "./bank-document";

export class Pause extends Error {}
type Access={portalUrl:string;login:string;password:string;reference:string};
const section=/^(?:mes |les |vos )?(?:documents(?: privés| personnels| comptables| de la copropriété)?|décomptes|charges|justificatifs|appels de fonds)$/i;
const challenge=/captcha|code (?:de |à )?(?:sécurité|vérification|usage unique)|authentification (?:à deux|forte)|confirmez votre identité/i;

async function connect(page:Page,access:Access,beforeLogin:()=>Promise<void>){
  const origins=allowedOrigins(access.portalUrl);
  const check=async()=>{
    if(!acceptsUrl(page.url(),origins)||await page.getByText(challenge).first().isVisible()||
      await page.locator('input[id*="captcha" i]:visible,iframe[src*="captcha"]:visible,input[autocomplete="one-time-code"]:visible').count())
      throw new Pause("Vérification demandée par le syndic ou redirection non reconnue.");
  };
  await page.goto(access.portalUrl,{waitUntil:"domcontentloaded"}).catch(()=>{throw new Pause("Portail inaccessible ou redirection non reconnue. Vérifiez le site du syndic.")});
  await check();
  const entry=page.getByRole("button",{name:/^(?:me connecter|je me connecte|se connecter|connexion)$/i})
    .or(page.getByRole("link",{name:/^(?:me connecter|je me connecte|se connecter|connexion)$/i})).first();
  const login=page.locator('input:is([type=email],[autocomplete=username],[type=text],:not([type])):visible');
  await login.first().or(entry).first().waitFor({timeout:15000}).catch(()=>{});
  await check();
  if(!await login.count()&&await entry.isVisible())await entry.click();
  await login.first().waitFor({timeout:7000}).catch(()=>{throw new Pause("Champ identifiant introuvable. Vérifiez le formulaire du portail.")});
  await check();
  if(await login.count()!==1)throw new Pause("Formulaire de connexion non reconnu.");
  await beforeLogin();
  await login.fill(access.login);
  const password=page.locator('input[type=password]:visible');
  if(!await password.count()){
    await page.getByRole("button",{name:/^(continuer|suivant|valider)$/i}).click();
    await password.waitFor();
  }
  await check();
  await beforeLogin();
  await password.fill(access.password);
  await page.locator('button:visible,input[type=submit]:visible').filter({hasText:/^(?:me connecter|je me connecte|se connecter|connexion|valider|accéder à mon espace)$/i})
    .or(page.locator('input[type=submit]:visible,button[type=submit]:visible')).first().click();
  const menu=page.getByText(section,{exact:true}).first();
  await menu.waitFor({timeout:20000}).catch(()=>{throw new Pause("Connexion ou espace documents non confirmé. Vérifiez le portail et les éventuels codes demandés.")});
  await check();
  if(await password.count())throw new Pause("Connexion non confirmée.");
  await menu.click();
}

const fonciaPdfs="https://fon-mil-prod-plato-prv.s3.eu-west-3.amazonaws.com";
const rows='a[href]:visible,button:visible,[role=button]:visible';
async function documents(page:Page){
  return page.locator(rows).evaluateAll(elements=>elements.map((e,i)=>{
    const row=e.closest('tr,li,[role=row],article')??e.parentElement;
    const labels=[e.getAttribute("aria-label"),e.getAttribute("title"),e.textContent].map(l=>l?.trim()??"");
    const label=labels.find(l=>/^Télécharger en PDF - (BILAN-CHARGES|SITUATION-COMPTE)-\d{8}-\d{8}$/i.test(l))??
      labels.find(l=>/télécharger|telecharger|download/i.test(l))??labels.join(" ");
    return {i,label,title:(row?.textContent??label).replace(/\s+/g," ").trim().slice(0,200),
      href:e instanceof HTMLAnchorElement?e.href:""};
  }).filter(x=>/\.pdf(?:$|[?#])|telecharger|télécharger|download/i.test(x.href)||/telecharger|télécharger|download/i.test(x.label)));
}

async function download(page:Page,item:Awaited<ReturnType<typeof documents>>[number],origins:string[]){
  const max=20*1024*1024;
  if(item.href && acceptsUrl(item.href,origins) && /\.pdf(?:$|[?#])/i.test(item.href)){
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
  const link=page.locator(rows).nth(item.i);
  const annual=/^Télécharger en PDF - ((?:BILAN-CHARGES|SITUATION-COMPTE)-\d{8}-\d{8})$/i.exec(item.label);
  if(annual&&origins.includes("https://myfoncia.com")){
    const [popup,pdf]=await Promise.all([
      page.waitForEvent("popup",{timeout:15000}),
      page.context().waitForEvent("response",{timeout:15000,predicate:r=>
        r.ok()&&r.request().isNavigationRequest()&&new URL(r.url()).origin===fonciaPdfs&&
        (r.headers()["content-disposition"]??"").includes(annual[1]+".pdf")}),
      link.click()
    ]);
    if(popup.url()!==pdf.url())throw Error();
    const size=Number(pdf.headers()["content-length"]);
    if(!(size>0&&size<=max))throw Error();
    const bytes=await pdf.body();
    if(bytes.length!==size)throw Error();
    return bytes;
  }
  if(!/^(?:télécharger|telecharger|download)(?: (?:le )?(?:document|pdf|fichier))?$/i.test(item.label))throw Error();
  const [file]=await Promise.all([page.waitForEvent("download",{timeout:12000}),link.click()]);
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
    args:chromium.args.filter(a=>!a.includes("disable-web-security")&&!a.includes("ignore-certificate")&&!a.includes("disable-site-isolation")),
    headless:true,env:{HOME:"/tmp",TMPDIR:"/tmp",LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH??""}});
  const stop=setTimeout(()=>void browser.close().catch(()=>{}),195000);
  const deadline=Date.now()+150000;
  try{
    const context=await browser.newContext({serviceWorkers:"block",locale:"fr-FR"});
    await context.route("**/*",route=>{
      const req=route.request();
      const pdf=access.portalUrl==="https://myfoncia.com/"&&req.method()==="GET"&&
        req.isNavigationRequest()&&acceptsUrl(req.url(),[fonciaPdfs]);
      return pdf||acceptsUrl(req.url(),origins)?route.continue():route.abort();
    });
    await context.routeWebSocket("**/*",socket=>socket.close());
    const page=await context.newPage();
    page.setDefaultTimeout(10000);
    await connect(page,access,beforeLogin).catch(error=>{
      if(error instanceof Pause)throw error;
      throw new Pause("Connexion interrompue au niveau du formulaire du syndic. Vérifiez les étapes de connexion.");
    });
    if(testOnly)return {more:false,skipped:0,seen:0};
    if(access.portalUrl==="https://myfoncia.com/"){
      const annual=page.getByRole("link",{name:"Lien vers les documents bilan annuel des charges"});
      await annual.waitFor({timeout:5000}).catch(()=>{});
      if(await annual.isVisible())await annual.click();
    }
    let read=0,skipped=0,seen=0;
    for(let n=1;n<=100;n++){
      if(Date.now()>deadline)throw new Pause("Pagination trop lente. Contrôle requis.");
      let items=await documents(page);
      for(let attempt=0;!items.length&&attempt<20;attempt++){
        await page.waitForTimeout(300);
        items=await documents(page);
      }
      if(!items.length)throw new Pause("Aucune liste de PDF reconnue. Vérifiez la rubrique Documents du portail.");
      if(n>=start){
        for(let i=n===start?position:0;i<items.length;i++){
          if(Date.now()>deadline||read>=15)return {more:true,skipped,seen};
          const item=items[i]!;
          const annualName=access.portalUrl==="https://myfoncia.com/"?
            /^Télécharger en PDF - ((?:BILAN-CHARGES|SITUATION-COMPTE)-\d{8}-\d{8})$/i.exec(item.label)?.[1]:undefined;
          if((annualName||relevant(item.title))&&!isBankDocument({fileName:item.title})){
            seen++;
            if(JSON.stringify((await documents(page))[i])!==JSON.stringify(item))throw new Pause("La liste du syndic a changé.");
            read++;
            const bytes=await download(page,item,origins).catch(()=>null);
            if(!acceptsUrl(page.url(),origins)||await page.locator("input[type=password]:visible").count())
              throw new Pause("Connexion interrompue.");
            const text=bytes?.subarray(0,5).toString()==="%PDF-"?await readPdfText(bytes,{timeoutMs:10000}).catch(()=>""):"";
            if(bytes&&matchesReference(text,access.reference)){
              const name=annualName?annualName+".pdf":item.title.replace(/[\\/\x00-\x1f]/g," ").replace(/\.pdf$/i,"").trim()+".pdf";
              await store(name,bytes,text);
            }else {
              skipped++;
              onSkip?.(!bytes?"Téléchargement impossible":!text?"PDF illisible ou sans texte":"Référence non confirmée");
            }
          }
          await checkpoint(n,i+1);
        }
      }
      const next=page.getByRole("button",{name:/^(?:page )?suivante?$/i}).or(page.getByRole("link",{name:/^(?:page )?suivante?$/i})).first();
      if(!await next.isVisible()||!await next.isEnabled()){
        if(n<start)throw new Pause("Pagination modifiée. Relancez la collecte.");
        return {more:false,skipped,seen};
      }
      await next.click();
      let advanced=false;
      for(let attempt=0;attempt<30;attempt++){
        await page.waitForTimeout(200);
        const after=await documents(page);
        if(after.length&&JSON.stringify(items)!==JSON.stringify(after)){advanced=true;break}
      }
      if(!advanced)throw new Pause("Page suivante non confirmée.");
      if(n>=start)await checkpoint(n+1,0);
    }
    throw new Pause("Plus de 100 pages. Contrôle du portail requis.");
  }finally{clearTimeout(stop);await browser.close()}
}

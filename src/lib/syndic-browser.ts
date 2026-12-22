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
      await page.locator('iframe[src*="captcha"]:visible,input[autocomplete="one-time-code"]:visible').count())
      throw new Pause("Vérification demandée par le syndic ou redirection non reconnue.");
  };
  await page.goto(access.portalUrl,{waitUntil:"domcontentloaded"});
  const login=page.locator('input:is([type=email],[autocomplete=username],[type=text],:not([type])):visible');
  await login.first().waitFor({timeout:15000});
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
  await password.fill(access.password);
  await page.locator('button:visible,input[type=submit]:visible').filter({hasText:/^(?:me connecter|je me connecte|se connecter|connexion|valider|accéder à mon espace)$/i})
    .or(page.locator('input[type=submit]:visible,button[type=submit]:visible')).first().click();
  const menu=page.getByText(section,{exact:true}).first();
  await menu.waitFor({timeout:20000}).catch(()=>{throw new Pause("Connexion ou espace documents non confirmé. Vérifiez le portail et les éventuels codes demandés.")});
  await check();
  if(await password.count())throw new Pause("Connexion non confirmée.");
  await menu.click();
}

const rows='a[href]:visible,button:visible,[role=button]:visible';
async function documents(page:Page){
  return page.locator(rows).evaluateAll(elements=>elements.map((e,i)=>{
    const row=e.closest('tr,li,[role=row],article')??e.parentElement;
    const label=(e.textContent+" "+(e.getAttribute("title")??"")+" "+(e.getAttribute("aria-label")??"")).trim();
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
    await context.route("**/*",route=>acceptsUrl(route.request().url(),origins)?route.continue():route.abort());
    await context.routeWebSocket("**/*",socket=>socket.close());
    const page=await context.newPage();
    page.setDefaultTimeout(10000);
    await connect(page,access,beforeLogin);
    if(testOnly)return {more:false,skipped:0,seen:0};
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
          if(relevant(item.title)&&!isBankDocument({fileName:item.title})){
            seen++;
            if(JSON.stringify((await documents(page))[i])!==JSON.stringify(item))throw new Pause("La liste du syndic a changé.");
            read++;
            const bytes=await download(page,item,origins).catch(()=>null);
            if(!acceptsUrl(page.url(),origins)||await page.locator("input[type=password]:visible").count())
              throw new Pause("Connexion interrompue.");
            const text=bytes?.subarray(0,5).toString()==="%PDF-"?await readPdfText(bytes,{timeoutMs:10000}).catch(()=>""):"";
            if(bytes&&matchesReference(text,access.reference)){
              const name=item.title.replace(/[\\/\x00-\x1f]/g," ").replace(/\.pdf$/i,"").trim()+".pdf";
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

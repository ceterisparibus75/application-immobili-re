// @vitest-environment node
import {it,expect,vi} from "vitest";
import {chromium} from "playwright-core";
import {browse} from "./syndic-browser";
vi.mock("@sparticuz/chromium",()=>({default:{args:[],executablePath:async()=>""}}));
vi.mock("./document-fulltext",()=>({readPdfText:async(b:Buffer)=>b.toString()}));

it.skipIf(!process.env.SYNDIC_BROWSER_TEST)("parcourt deux pages locales, écarte le mauvais immeuble et poursuit après un PDF illisible",async()=>{
  const browser=await chromium.launch({executablePath:chromium.executablePath(),headless:true});
  const context=await browser.newContext();
  const page=await context.newPage();
  const home='<input type="email"><input type="password"><button type="submit" onclick="location.href=\'/menu\'">Connexion</button>';
  const routes:Record<string,string>={
    "/":home,"/menu":'<a href="/docs">Mes documents</a>',
    "/docs":'<li><a href="/1.pdf">Décompte 2024</a></li><li><a href="/2.pdf">Facture eau</a></li><a href="/more">Suivant</a>',
    "/more":'<li><a href="/3.pdf">Décompte 2025</a></li>',
    "/1.pdf":"%PDF-1.7 Autre immeuble 555555","/2.pdf":"Erreur","/3.pdf":"%PDF-1.7 copropriété 123456"
  };
  await page.route("**/*",route=>route.fulfill({contentType:"text/html; charset=utf-8",body:routes[new URL(route.request().url()).pathname]??""}));
  vi.spyOn(chromium,"launch").mockResolvedValue(browser);
  vi.spyOn(browser,"newContext").mockResolvedValue(context);
  vi.spyOn(context,"newPage").mockResolvedValue(page);
  const store=vi.fn(async()=>{});
  try{
    const result=await browse({portalUrl:"https://myfoncia.com/",login:"demo@example.org",password:"test",reference:"123456"},
      1,0,async()=>{},store,async()=>{});
    expect(result).toEqual({more:false,seen:3,skipped:2});
    expect(store).toHaveBeenCalledTimes(1);
    expect(store).toHaveBeenCalledWith("Décompte 2025.pdf",expect.anything(),expect.anything());
  }finally{vi.restoreAllMocks();await browser.close()}
},45000);

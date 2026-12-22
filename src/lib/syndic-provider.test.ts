// @vitest-environment node
import {it,expect,vi,afterEach} from "vitest";
import {classify,checkScope,exclusive,decodeOriginal,listSources,listPage,readBundle} from "./syndic-provider";
import {reportBuildings} from "./syndic-links";

const auth={key:"test-key-only",account:"G-122-0"};
const scope={company:12,tag:"A"};
const meta={documentUid:41,companyUid:12,tags:["A"],filename:"Décompte annuel 2025.pdf",attachments:2};
const pdf=Buffer.from("%PDF-1.6 test").toString("base64");
function responses(...values:unknown[]){
  const mock=vi.fn(async()=>Response.json(values.shift()));
  vi.stubGlobal("fetch",mock);
  return mock;
}
afterEach(()=>vi.unstubAllGlobals());

it("réserve les rattachements aux années explicites et isole les appels",()=>{
  expect(classify(meta.filename,[])).toEqual({kind:"STATEMENT",fiscalYear:2025});
  expect(classify("Appels_de_fonds_2025.pdf",["Exercice-2025"])).toEqual({kind:"CALL",fiscalYear:null});
  expect(classify("Facture du 02-01-2026.pdf",[]).fiscalYear).toBeNull();
  expect(classify("Décompte 2024-2025.pdf",["Exercice-2025"]).fiscalYear).toBeNull();
  expect(classify("Réparation.pdf",["Exercice-2025"])).toEqual({kind:"PROOF",fiscalYear:2025});
  expect(classify("Décompte de gestion.pdf",[]).kind).toBe("PROOF");
  expect([...reportBuildings({buildings:[{buildingId:"a"},{buildingId:"b"}]},"x")]).toEqual(["a","b"]);
});
it("refuse une pièce hors périmètre, commune à deux sources ou malformée",()=>{
  expect(()=>checkScope({...meta,companyUid:13},scope)).toThrow();
  expect(()=>checkScope({...meta,tags:["B"]},scope)).toThrow();
  const rules=[{buildingId:"1",tag:"A"},{buildingId:"2",tag:"B"}];
  expect(exclusive(["A","B"],"1",rules)).toBe(false);
  expect(exclusive(["A"],"1",rules)).toBe(true);
  expect(()=>decodeOriginal("invalide.pdf",Buffer.from("invalide").toString("base64"))).toThrow();
});
it("contrôle le compte, ne renvoie pas la clé et filtre les portails inactifs",async()=>{
  const mock=responses({accountId:auth.account},[{companyUid:12,name:"Syndic",companyType:"ONLINE_PORTAL",portalRecords:[{active:false}]}],
    {maxPages:2,records:[meta]});
  expect(await listSources(auth)).toEqual([]);
  expect((await listPage(auth,scope,2)).records).toHaveLength(1);
  expect(mock).toHaveBeenLastCalledWith(expect.stringContaining("pageNumber=2"),expect.objectContaining({redirect:"error",cache:"no-store"}));
});
it("préserve les justificatifs suivants après une annexe refusée",async()=>{
  const document={meta_data:meta,fileContent:pdf};
  const list={totalCount:2,records:[{attachmentUid:1},{attachmentUid:2}]};
  const att={meta_data:{attachmentUid:2,filename:"réparation.pdf"},fileContent:pdf};
  responses(document,document,list,{meta_data:{attachmentUid:1,filename:"autre.zip"},fileContent:"AA=="},att);
  const files=[];
  for await(const file of readBundle(auth,scope,41,""))files.push(file);
  expect(files).toMatchObject([{remote:"41",fiscalYear:2025},{remote:"41/1",rejected:true},{remote:"41/2",fiscalYear:2025}]);
  const mock=responses(document,list,att);
  for await(const file of readBundle(auth,scope,41,"41/1"))expect(file.remote).toBe("41/2");
  expect(mock).toHaveBeenCalledTimes(3);
});

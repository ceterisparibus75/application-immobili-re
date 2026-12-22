// @vitest-environment node
import {it,expect,vi} from "vitest";
import {prismaMock as db} from "@/test/mocks/prisma";
import {collectPdf} from "./syndic-collect";
import {archiveSyndicPdf} from "./charge-original";
vi.mock("./charge-original",()=>({archiveSyndicPdf:vi.fn()}));

const target={nextAt:new Date(),societyId:"s",buildingId:"b",revision:"v1",portalUrl:"https://myfoncia.com/"};
const pdf=new Blob(["%PDF-1.7"]);
it("arrête une collecte révoquée et dédoublonne sous verrou après un dépôt interactif",async()=>{
  db.document.create.mockResolvedValue({id:"d"} as never);
  const cleanup=vi.fn(async()=>{});
  vi.mocked(archiveSyndicPdf).mockResolvedValue({fields:{},discardIfUnlinked:cleanup} as never);
  db.syndicSource.findFirst.mockResolvedValue({label:"Foncia"} as never);
  db.syndicSource.updateMany.mockResolvedValueOnce({count:0}).mockResolvedValue({count:1});
  db.syndicEvidence.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
    .mockResolvedValueOnce({documentId:"d"} as never).mockResolvedValue(null);
  const run=()=>collectPdf({...target,runId:"run"},"Décompte 2025.pdf",pdf,"texte");
  await expect(run()).rejects.toThrow("Source modifiée");
  expect(await run()).toBe("duplicate");
  expect(await run()).toBe("imported");
  expect(cleanup).toHaveBeenCalledTimes(2);
  expect(db.document.create).toHaveBeenCalledTimes(1);
  expect(db.syndicSource.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:{
    ...target,building:{societyId:"s",society:{isDemo:false}}
  }}));
  expect(db.document.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
    societyId:"s",buildingId:"b",syndicEvidence:{create:expect.objectContaining({kind:"STATEMENT",fiscalYear:2025})}
  })}));
});
it("écarte les RIB et les sources inactives avant tout dépôt",async()=>{
  vi.clearAllMocks();
  await expect(collectPdf({...target,runId:"run"},"RIB.pdf",pdf,"texte")).rejects.toThrow("hors périmètre");
  db.syndicSource.findFirst.mockResolvedValue(null);
  await expect(collectPdf({...target,runId:"run"},"Décompte.pdf",pdf,"texte")).rejects.toThrow("inactive");
  expect(archiveSyndicPdf).not.toHaveBeenCalled();
});

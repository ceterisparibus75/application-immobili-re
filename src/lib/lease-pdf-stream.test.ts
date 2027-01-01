// @vitest-environment node
import {describe,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import {inspectPdfStream} from "./lease-pdf-stream";
import {MAX_DOCUMENT_UPLOAD_SIZE_BYTES as max} from "./document-upload-security";

const pdf=Buffer.from("%PDF-1.6\nexemple\n%%EOF\r\n");
const open=(parts:Buffer[])=>async()=>new ReadableStream<Uint8Array>({start(c){for(const p of parts)c.enqueue(p);c.close();}});
describe("Contrôle des PDF distants",()=>{
  it("empreinte exacte même pour des blocs d’un octet",async()=>{
    expect(await inspectPdfStream(open(Array.from(pdf,n=>Buffer.from([n]))),pdf.length)).toBe(createHash("sha256").update(pdf).digest("hex"));
  });
  it("tolère un ancien marqueur suivi d’une révision terminée",async()=>{
    const parts=[pdf,Buffer.alloc(5000,32),Buffer.from("fin\n%%EOF")];
    expect(await inspectPdfStream(open(parts),null)).toBe(createHash("sha256").update(Buffer.concat(parts)).digest("hex"));
  });
  it.each([0,-1,max+1,2.1])("refuse avant téléchargement la taille %i",async n=>{
    const f=vi.fn(open([pdf]));expect(await inspectPdfStream(f,n)).toBeNull();expect(f).not.toHaveBeenCalled();
  });
  it.each([pdf.length+1,pdf.length-1])("refuse une longueur différente de %i",async n=>{
    expect(await inspectPdfStream(open([pdf]),n)).toBeNull();
  });
  it.each(["","hello%%EOF","%PDF-1.7","%PDF-\n%%EOF\nrévision inachevée"])("écarte une structure incomplète %s",async s=>{
    expect(await inspectPdfStream(open([Buffer.from(s)]),null)).toBeNull();
  });
  it("accepte exactement le plafond en blocs et coupe le dépassement sans taille déclarée",async()=>{
    const block=Buffer.alloc(1024*1024,65);
    const parts=[Buffer.from("%PDF-"),...Array(99).fill(block),block.subarray(10),Buffer.from("%%EOF")];
    expect(await inspectPdfStream(open(parts),max)).toHaveLength(64);
    expect(await inspectPdfStream(open([...parts,Buffer.from(" ")]),null)).toBeNull();
  });
  it("refuse une interruption et permet une nouvelle lecture",async()=>{
    expect(await inspectPdfStream(async()=>new ReadableStream({start(c){c.error(Error("coupure"));}}),null)).toBeNull();
    expect(await inspectPdfStream(open([pdf]),null)).toHaveLength(64);
  });
  it("annule une lecture figée",async()=>{
    const cancel=vi.fn();
    expect(await inspectPdfStream(async()=>new ReadableStream({cancel}),null,15)).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("arrête les en-têtes bloqués",async()=>{
    const read=async(signal:AbortSignal)=>new Promise<null>(r=>signal.addEventListener("abort",()=>r(null)));
    expect(await inspectPdfStream(read,null,15)).toBeNull();
  });
});

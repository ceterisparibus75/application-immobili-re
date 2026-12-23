import JSZip from "jszip";
import type {Page} from "playwright-core";

const limit=20*1024*1024;
export async function annualPdfs(bytes:Buffer,expected:string[]){
  if(!expected.length||expected.length>5||new Set(expected).size!==expected.length||bytes.length>limit)throw Error();
  const zip=await JSZip.loadAsync(bytes);
  const files=Object.values(zip.files).filter(f=>!f.dir);
  if(files.length!==expected.length)throw Error();
  const result=new Map<string,Buffer>();
  let total=0;
  for(const entry of files){
    if(!expected.includes(entry.name)||entry.unsafeOriginalName!==entry.name||!entry.name.endsWith(".pdf")||entry.name.includes("/"))throw Error();
    const parts:Buffer[]=[];
    await new Promise<void>((resolve,reject)=>{
      const stream=entry.nodeStream("nodebuffer");
      stream.on("data",part=>{
        total+=part.length;
        if(total>limit){stream.pause();reject(Error());return}
        parts.push(Buffer.from(part));
      }).on("error",reject).on("end",()=>resolve()).resume();
    });
    const pdf=Buffer.concat(parts);
    if(pdf.toString("ascii",0,5)!=="%PDF-")throw Error();
    result.set(entry.name,pdf);
  }
  return result;
}

// Le ZIP du portail est associé aux noms des cases cochées, jamais à leur ordre.
export async function downloadAnnualGroup(page:Page,names:string[]){
  if(new Set(names).size!==names.length)throw Error();
  const boxes=names.map(name=>page.getByRole("checkbox",{name:"Selectionner le document - "+name,exact:true})
    .or(page.getByRole("checkbox",{name:"Sélectionner le document - "+name,exact:true})));
  if(await page.getByRole("checkbox",{checked:true}).count())throw Error();
  for(const box of boxes)if(await box.count()!==1)throw Error();
  try{
    for(const box of boxes)await box.check({timeout:3000});
    if(await page.getByRole("checkbox",{checked:true}).count()!==boxes.length)throw Error();
    const button=page.getByRole("button",{name:"Télécharger les "+names.length+" documents",exact:true});
    await button.waitFor({timeout:3000});
    const [file]=await Promise.all([page.waitForEvent("download",{timeout:15000}),button.click()]);
    try{
      const chunks:Buffer[]=[];
      let size=0;
      for await(const chunk of await file.createReadStream()){
        size+=chunk.length;
        if(size>limit)throw Error();
        chunks.push(chunk);
      }
      return await annualPdfs(Buffer.concat(chunks),names);
    }finally{await file.delete()}
  }finally{
    for(const box of boxes)if(await box.isChecked({timeout:1000}).catch(()=>false))await box.uncheck({timeout:2000});
  }
}

import {readFile,writeFile} from "node:fs/promises";
import JSZip from "jszip";
const zip=new JSZip();
for(const name of ["manifest.json","popup.html","popup.js","bridge.js","worker.js"]){
  zip.file(name,await readFile("extension/syndics/"+name),{date:new Date("2026-01-01T00:00:00Z")});
}
await writeFile("public/mygestia-syndics.zip",await zip.generateAsync({type:"nodebuffer",compression:"DEFLATE"}));

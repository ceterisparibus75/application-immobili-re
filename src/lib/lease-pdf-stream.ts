import {createHash} from "node:crypto";
import {MAX_DOCUMENT_UPLOAD_SIZE_BYTES as maxBytes} from "./document-upload-security";

type Open = (signal:AbortSignal)=>Promise<ReadableStream<Uint8Array>|null>;

// Une seule pièce à la fois. Ne conserver ni le PDF ni une vue sur son dernier bloc.
export async function inspectPdfStream(open:Open, declared:number|null, idleMs=10_000){
  if(declared!==null&&(!Number.isSafeInteger(declared)||declared<1||declared>maxBytes))return null;
  const controller=new AbortController();
  const idle=setTimeout(()=>controller.abort(),idleMs);
  let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
  const cancel=()=>{void reader?.cancel().catch(()=>{});};
  controller.signal.addEventListener("abort",cancel,{once:true});
  try{
    const body=await open(controller.signal);
    if(!body)return null;
    reader=body.getReader();
    if(controller.signal.aborted){cancel();return null;}
    const hash=createHash("sha256");
    const head=Buffer.alloc(5),tail=Buffer.alloc(1024);
    let bytes=0;
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      if(controller.signal.aborted)return null;
      if(!value.byteLength)continue;
      idle.refresh();
      if(bytes+value.byteLength>(declared??maxBytes))return null;
      if(bytes<head.length)head.set(value.subarray(0,head.length-bytes),bytes);
      bytes+=value.byteLength;
      if(bytes>=5&&head.toString("latin1")!=="%PDF-")return null;
      const keep=Math.min(tail.length,value.byteLength);
      tail.copyWithin(0,keep);
      tail.set(value.subarray(value.byteLength-keep),tail.length-keep);
      hash.update(value);
    }
    if(controller.signal.aborted||bytes<10||(declared!==null&&bytes!==declared))return null;
    if(!/%%EOF[\x09\x0a\x0c\x0d ]*$/.test(tail.toString("latin1")))return null;
    return hash.digest("hex");
  }catch{
    return null;
  }finally{
    clearTimeout(idle);
    controller.abort();
    reader?.releaseLock();
  }
}

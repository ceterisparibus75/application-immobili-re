import {readOriginal} from "@/lib/reception-file";
import {receptionSession} from "@/lib/reception-session";
export async function GET(req:Request){
  const id=new URL(req.url).searchParams.get("id")??"";
  const missing=()=>new Response(null,{status:404,headers:{"Cache-Control":"private, no-store"}});
  if(!/^[a-f0-9]{64}$/.test(id))return missing();
  try{
    const bytes=await receptionSession((q,c)=>readOriginal(q,c,id));
    if(!bytes)return missing();
    const ext=Buffer.from(bytes.subarray(0,5)).toString()==="%PDF-"?"pdf":"bin";
    return new Response(bytes,{headers:{"Cache-Control":"private, no-store","Content-Type":"application/octet-stream",
      "X-Content-Type-Options":"nosniff","Content-Disposition":'attachment; filename="piece-'+id.slice(0,12)+'.'+ext+'"'}});
  }catch{return missing()}
}

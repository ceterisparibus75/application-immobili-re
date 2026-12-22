"use client";
import {useEffect,useRef,useState} from "react";
import {useRouter} from "next/navigation";
import {Button} from "@/components/ui/button";
import {useConfirm} from "@/components/ui/confirm-dialog";
import {collectDrop,relativeName} from "@/lib/folder-import";
import {chargeFingerprint} from "@/lib/analyze-charge-pdf";
import {importSyndic} from "@/actions/syndic";
import {classify} from "@/lib/syndic-provider";

type Entry={file:File;channel:"browser"|"folder"|"selection";key:string;error?:string};
type Folder={name:string;values:()=>AsyncIterable<{kind:string;getFile:()=>Promise<File>}>};
const MAX=20*1024*1024;
const supported=(f:File)=>f.size>0&&f.size<=MAX&&/\.(pdf|jpg|jpeg|png)$/i.test(f.name);
const keyOf=(f:File)=>[f.name,f.size,f.lastModified].join("/");

async function stage(file:File){
  const ext=/\.pdf$/i.test(file.name)?"pdf":/\.png$/i.test(file.name)?"png":"jpg";
  const mimeType=ext==="pdf"?"application/pdf":ext==="png"?"image/png":"image/jpeg";
  const response=await fetch("/api/storage/signed-upload",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({filename:"syndic-"+crypto.randomUUID()+"."+ext,fileSize:file.size,mimeType})});
  if(!response.ok)throw Error();
  const {storagePath,signedUrl}=await response.json();
  if(!(await fetch(signedUrl,{method:"PUT",body:file,headers:{"Content-Type":mimeType}})).ok)throw Error();
  return String(storagePath);
}

export function Direct({name,buildingId,societyId,url,revision,label}:{name:string;buildingId:string;societyId:string;url:string;revision:string;label:string}){
  const [rows,setRows]=useState<Entry[]>([]);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState("");
  const [bridge,setBridge]=useState("");
  const [handle,setHandle]=useState<Folder|null>(null);
  const [canWatch,setCanWatch]=useState(false);
  const picker=useRef<HTMLInputElement>(null);
  const router=useRouter();
  const confirm=useConfirm();

  function append(files:File[],channel:Entry["channel"],ignored=0){
    const valid=files.filter(supported);
    setRows(old=>[...old,...valid.map(file=>({file,channel,key:crypto.randomUUID()}))]);
    const skipped=files.length-valid.length+ignored;
    if(skipped)setStatus(skipped+" élément(s) ignoré(s). PDF, JPEG ou PNG jusqu’à 20 Mo par pièce.");
  }
  useEffect(()=>{
    const request=crypto.randomUUID();
    const frame=requestAnimationFrame(()=>{
      setBridge(request);
      setCanWatch("showDirectoryPicker" in window);
    });
    function receive(event:MessageEvent){
      if(event.source!==window || event.origin!==window.location.origin || event.data?.request!==request || event.data?.type!=="mygestia:pdf")return;
      const file=event.data.file;
      if(file instanceof File && supported(file)){
        append([file],"browser");
        window.postMessage({type:"mygestia:received",request,transfer:event.data.transfer},window.location.origin);
      }
    }
    function switchFolder(e:Event){
      if((e as CustomEvent).detail!==request)setHandle(null);
    }
    window.addEventListener("message",receive);
    window.addEventListener("syndic:watch",switchFolder);
    return ()=>{
      cancelAnimationFrame(frame);
      window.removeEventListener("message",receive);
      window.removeEventListener("syndic:watch",switchFolder);
    };
  },[]);

  useEffect(()=>{
    if(!handle)return;
    const seen=new Set<string>();
    let stopped=false,scanning=false,initial=true;
    async function scan(){
      if(stopped||scanning||!handle)return;
      scanning=true;
      try{
        const batch:File[]=[];
        for await(const entry of handle.values()){
          if(entry.kind!=="file")continue;
          const file=await entry.getFile();
          if(!supported(file)||seen.has(keyOf(file)))continue;
          seen.add(keyOf(file));
          if(!initial)batch.push(file);
        }
        if(!stopped){
          if(initial)setStatus("Dossier prêt. Téléchargez les nouvelles pièces dans ce dossier.");
          if(batch.length)append(batch,"folder");
          initial=false;
        }
      }catch{if(!stopped){setHandle(null);setStatus("Lecture du dossier interrompue. Sélectionnez à nouveau les fichiers.")}}
      finally{scanning=false}
    }
    void scan();
    const timer=setInterval(scan,5000);
    window.addEventListener("focus",scan);
    return ()=>{stopped=true;clearInterval(timer);window.removeEventListener("focus",scan)};
  },[handle]);

  async function watch(){
    try{
      const picked=await (window as unknown as {showDirectoryPicker:()=>Promise<Folder>}).showDirectoryPicker();
      window.dispatchEvent(new CustomEvent("syndic:watch",{detail:bridge}));
      setStatus("Préparation du dossier…");setHandle(picked);
    }catch{setStatus("Aucun nouveau dossier sélectionné.")}
  }
  async function save(){
    const snapshot=rows;
    if(!await confirm({title:"Archiver "+snapshot.length+" pièce(s) dans la GED ?",description:name+" · "+label+". Vérifiez que tous les fichiers concernent cet immeuble."}))return;
    setBusy(true);
    let added=0,duplicates=0,errors=0;
    for(const [index,row] of snapshot.entries()){
      setStatus("Pièce "+(index+1)+" sur "+snapshot.length);
      try{
        const digest=await chargeFingerprint(row.file);
        const pdf=/\.pdf$/i.test(row.file.name)&&row.file.size<=3*1024*1024?new FormData():undefined;
        pdf?.set("file",row.file);
        const result=await importSyndic(societyId,{buildingId,revision,fileName:row.file.name,digest,storagePath:pdf?"":await stage(row.file),channel:row.channel},pdf);
        if(result.error)throw new Error(result.error);
        if(result.duplicate)duplicates++;else added++;
        setRows(old=>old.filter(r=>r.key!==row.key));
      }catch{
        errors++;
        setRows(old=>old.map(r=>r.key===row.key?{...row,error:"Échec du dépôt · Vérifiez le format et la destination."}:r));
      }
    }
    setStatus(added+" ajout(s) · "+duplicates+" doublon(s) ignoré(s) · "+errors+" à reprendre");
    setBusy(false);router.refresh();
  }
  return <div data-syndic-pending={rows.length||busy||handle?buildingId:undefined} className="mt-3 space-y-3">
    <div className="flex flex-wrap items-center gap-3">
      <Button asChild size="sm"><a href={url} data-mg-portal={bridge} data-mg-building={name} target="_blank" rel="noopener noreferrer">Ouvrir {label} ↗</a></Button>
      <span className="break-all text-muted-foreground">{new URL(url).hostname}</span>
    </div>
    <div className="rounded-lg border border-dashed bg-muted/30 p-3" onDragOver={e=>e.preventDefault()} onDrop={async e=>{
      e.preventDefault();
      try{const selection=await collectDrop(e.dataTransfer,false);append(selection.files,"selection",selection.ignored.length)}
      catch{setStatus("Dossier illisible. Utilisez le sélecteur.")}
    }}>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={()=>picker.current?.click()}>Choisir les fichiers</Button>
        <input hidden ref={picker} type="file" multiple accept=".pdf,.jpg,.jpeg,.png" onChange={e=>{append(Array.from(e.target.files??[]),"selection");e.target.value=""}}/>
        {canWatch&&<Button size="sm" variant="outline" onClick={()=>handle?setHandle(null):void watch()}>{handle?"Arrêter le suivi · "+handle.name:"Suivre un dossier local"}</Button>}
        <span className="text-muted-foreground">ou déposer les fichiers et sous-dossiers</span>
      </div>
      {canWatch&&<p className="mt-2 text-xs text-muted-foreground">Un seul dossier suivi par onglet. Choisissez un dossier dédié à cet immeuble avant de télécharger. Seuls les nouveaux fichiers à la racine sont proposés pendant que la page reste ouverte.</p>}
      {rows.length>0&&<div className="mt-3 space-y-2">
        <div className="max-h-72 overflow-auto">{rows.map(row=>{
          const detected=classify(row.file.name,[]);
          return <div key={row.key} className="flex flex-wrap items-center gap-2 border-t py-2">
            <span className="min-w-0 flex-1 break-all">{relativeName(row.file)}</span>
            <span>{detected.kind==="CALL"?"Appel de fonds":detected.fiscalYear??"Exercice à vérifier"}</span>
            {row.error&&<span className="text-destructive">{row.error}</span>}
            <Button size="sm" variant="outline" disabled={busy} onClick={()=>setRows(old=>old.filter(r=>r.key!==row.key))}>Retirer</Button>
          </div>;
        })}</div>
        <Button size="sm" disabled={busy} onClick={save}>Archiver dans la GED · {rows.length}</Button>
      </div>}
      <p className="mt-1" role="status">{status}</p>
    </div>
  </div>;
}

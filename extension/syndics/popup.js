const statusLine=document.getElementById("status");
const transfer=document.getElementById("transfer");
const list=document.getElementById("list");

// Exécuté uniquement sur l’onglet sélectionné après action de l’utilisateur.
async function visibleFiles(origin,selection){
  if(location.origin!==origin)throw Error();
  const links=new Map();
  for(const a of document.querySelectorAll("a[href]")){
    if(!a.getClientRects().length || getComputedStyle(a).visibility!=="visible")continue;
    let url;
    try{url=new URL(a.href)}catch{continue}
    if(url.origin!==origin || url.protocol!=="https:" || url.username || url.password)continue;
    if(!/\.pdf$/i.test(url.pathname) && !/\.pdf$/i.test(a.download))continue;
    if(links.has(url.href))continue;
    let name=a.download||url.pathname.split("/").pop();
    try{name=decodeURIComponent(name)}catch{continue}
    if(!/\.pdf$/i.test(name))continue;
    name=name.replace(/[\\/]/g,"-").slice(0,-4).slice(0,230)+".pdf";
    links.set(url.href,{name,title:(a.innerText||a.title||name).trim().slice(0,160)});
  }
  // Les adresses de téléchargement restent dans le portail.
  const snapshot=async href=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(href)))).join("-");
  if(!selection)return Promise.all([...links].map(async([href,info])=>({...info,id:await snapshot(href)})));
  for(const [href,info] of links){
    if(info.name!==selection.name||await snapshot(href)!==selection.id)continue;
    const resp=await fetch(href,{mode:"same-origin",redirect:"error",signal:AbortSignal.timeout(25000)});
    if(!resp.ok || !resp.body)throw Error();
    const reader=resp.body.getReader(), chunks=[];
    let size=0;
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>20*1024*1024){await reader.cancel();throw Error()}
      chunks.push(value);
    }
    const blob=new Blob(chunks);
    if(await blob.slice(0,5).text()!=="%PDF-")throw Error();
    const pdf=await new Promise((resolve,reject)=>{
      const r=new FileReader();
      r.onload=()=>resolve(r.result.split(",")[1]);
      r.onerror=reject;
      r.readAsDataURL(blob);
    });
    return {pdf,name:info.name};
  }
  throw Error();
}

async function start(){
  const [tab]=await chrome.tabs.query({currentWindow:true,active:true});
  const session=(await chrome.storage.session.get(String(tab.id)))[String(tab.id)];
  if(!session || !tab.url)throw Error();
  const {app,request,building,origin}=session;
  const current=new URL(tab.url).origin;
  if(current!==origin && !(origin==="https://myfoncia.com"&&current==="https://my-foncia.fonciamillenium.net"))throw Error();
  if(!await chrome.tabs.sendMessage(app,{check:true,request}))throw Error();
  document.getElementById("building").textContent=building+" · "+new URL(current).hostname;
  const read=async selection=>(await chrome.scripting.executeScript({target:{tabId:tab.id},func:visibleFiles,args:[current,selection]}))[0].result;
  const files=await read(null);
  if(!files.length){
    statusLine.textContent="Aucun lien PDF direct visible. Affichez les documents puis rouvrez l’extension, ou utilisez le dossier de téléchargement dans MyGestia.";
    return;
  }
  statusLine.textContent="Vérifiez l’immeuble et sélectionnez les PDF. Gardez cette fenêtre ouverte pendant le transfert.";
  const boxes=files.map(file=>{
    const row=document.createElement("label"),box=document.createElement("input");
    box.type="checkbox";
    row.append(box,document.createTextNode(" "+file.title+(file.name!==file.title?" · "+file.name:"")));
    list.append(row);
    return box;
  });
  transfer.hidden=false;
  transfer.onclick=async()=>{
    transfer.disabled=true;
    let sent=0,failed=0;
    boxes.forEach(b=>b.disabled=true);
    for(const [i,box] of boxes.entries()){
      if(!box.checked)continue;
      try{
        statusLine.textContent="Lecture de "+files[i].name;
        const data=await read(files[i]);
        if(!data?.pdf || !await chrome.tabs.sendMessage(app,{request,...data}))throw Error();
        sent++;box.checked=false;
      }catch{failed++}
    }
    statusLine.textContent=sent+" transféré(s), "+failed+" échec(s). Retournez dans MyGestia pour confirmer l’archivage.";
    boxes.forEach(b=>b.disabled=false);
    transfer.disabled=false;
  };
}
start().catch(()=>{statusLine.textContent="Ouvrez le portail depuis Charges → Extranets des syndics. Une fois connecté, revenez sur le domaine du portail et affichez les PDF. Si le site change de domaine, utilisez le dossier local."});

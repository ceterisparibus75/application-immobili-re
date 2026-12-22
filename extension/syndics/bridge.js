const onPage=()=>location.pathname.replace(/\/$/,"")==="/charges/syndics";
const linkFor=request=>Array.from(document.querySelectorAll("a[data-mg-portal]")).find(a=>a.dataset.mgPortal===request);
document.addEventListener("click",event=>{
  if(!event.isTrusted||!onPage()||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey)return;
  const link=event.target.closest("a[data-mg-portal]");
  if(!link||!link.dataset.mgPortal||link.protocol!=="https:")return;
  event.preventDefault();
  chrome.runtime.sendMessage({open:link.href,request:link.dataset.mgPortal,building:link.dataset.mgBuilding})
    .then(ok=>{if(!ok)window.open(link.href,"_blank","noopener,noreferrer")})
    .catch(()=>window.open(link.href,"_blank","noopener,noreferrer"));
},true);

chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(sender.id!==chrome.runtime.id||!onPage()||!message.request||!linkFor(message.request))return;
  if(message.check){reply(true);return}
  if(!message.pdf || message.pdf.length>28000000 || !message.name?.endsWith(".pdf"))return;
  const binary=atob(message.pdf);
  if(!binary.startsWith("%PDF-"))return;
  const bytes=new Uint8Array(binary.length);
  for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
  const file=new File([bytes],message.name,{type:"application/pdf"});
  const transfer=crypto.randomUUID();
  const timer=setTimeout(()=>finish(false),5000);
  function finish(ok){
    window.removeEventListener("message",ack);
    clearTimeout(timer);
    reply(ok);
  }
  function ack(event){
    if(event.source===window && event.origin===location.origin && event.data?.type==="mygestia:received" &&
      event.data.transfer===transfer && event.data.request===message.request)finish(true);
  }
  window.addEventListener("message",ack);
  window.postMessage({type:"mygestia:pdf",request:message.request,transfer,file},location.origin);
  return true;
});

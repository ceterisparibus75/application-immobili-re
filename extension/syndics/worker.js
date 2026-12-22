chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(sender.id!==chrome.runtime.id || !sender.tab?.id || !message.open || !message.request)return;
  const from=new URL(sender.url);
  if(from.origin!=="https://app.mygestia.immo" || from.pathname.replace(/\/$/,"")!=="/charges/syndics")return;
  const dest=new URL(message.open);
  if(dest.protocol!=="https:" || dest.password || dest.username || dest.search || dest.hash)return;
  chrome.tabs.create({url:dest.href}).then(async tab=>{
    await chrome.storage.session.set({[String(tab.id)]:{
      app:sender.tab.id,request:message.request,building:message.building,origin:dest.origin
    }});
    reply(true);
  }).catch(()=>reply(false));
  return true;
});
chrome.tabs.onRemoved.addListener(id=>chrome.storage.session.remove(String(id)));

export function expiryLabel(expiry:Date,now=new Date()){
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Paris",year:"numeric",month:"2-digit",day:"2-digit"}).format(now);
  const date=expiry.toISOString().slice(0,10);
  const days=(Date.parse(date)-Date.parse(today))/86400000;
  const label=date.split("-").reverse().join("/");
  if(days<0)return "Échue le "+label;
  if(days===0)return "Échéance aujourd’hui · "+label;
  return "Échéance le "+label+(days<=30?" · "+days+" j restants":"");
}

export function fileIssue(file:File){
  if(!file.size) return "Le fichier est vide. Choisissez un autre PDF.";
  if(file.size>10*1024*1024) return "Le PDF dépasse 10 Mo.";
  if(file.type!=="application/pdf" || !/\.pdf$/i.test(file.name)) return "Choisissez un fichier PDF avec l’extension .pdf.";
  return "";
}

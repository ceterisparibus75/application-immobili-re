"""Collecte locale. Classement par destinataire explicite, sans écriture comptable."""
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unicodedata
import xml.etree.ElementTree as ET

BASE = Path(__file__).resolve().parent
def plain(s):
    return unicodedata.normalize("NFKD", s.lower()).encode("ascii","ignore").decode()

def destination(text, companies):
    t = plain(text)
    labels = r"(?:facture a|adresse de facturation|destinataire|client|preneur|souscripteur|assure|titulaire|bill to|acheteur|acheteur facture)"
    hits = []
    for c in companies:
        pattern = r"\b" + r"[ ._-]*".join(re.findall("[a-z0-9]+",plain(c))) + r"\b"
        if re.search(pattern,t):
            hits.append((c,pattern))
    if len(hits)!=1:
        return
    c,p = hits[0]
    if not re.search(r"\b"+labels+r"\s*[:\-]?\s*(?:(?:sci|sas|sarl|sasU|societe)\s+)?"+p,t,re.I):
        return
    if re.search(r"\b(?:pro[ -]?forma|devis|bon de commande|relance|duplicata|facture exemple)\b",t):
        return
    if re.search(r"\b(?:facture|avoir|invoice|credit note)\b",t):
        dates = set()
        for d in re.findall(r"\b(?:date de (?:la )?facture|date de facturation|date d.emission|date de l.avoir|invoice date|facture du|avoir du)\s*:?\s*(\d{2}/\d{2}/\d{4}|\d{4}-\d{2}-\d{2})\b",t):
            dates.add(dt.datetime.strptime(d,"%d/%m/%Y" if "/" in d else "%Y-%m-%d").date())
        if len(dates)!=1:
            return
        d=dates.pop()
        year=d.year-int(c=="AJ-HOLD" and d.month<7)
        path=Path(c)/"Comptabilité"/(f"{year}-{year+1}" if c=="AJ-HOLD" else str(year))/"Charges"
        if c!="AJ-HOLD":
            path/=d.strftime("%Y-%m")
        return path,"Avoir probable" if re.search(r"\b(avoir|credit note)\b",t) else "Facture probable"
    if re.search(r"\bcontrat (?:de|d.)",t):
        return Path(c)/"Contrats","À examiner"

def subdivision(base,rel,text,rules):
    if rel.name=="Contrats" and not (base/rel).is_dir() and (base/rel.parent/"contrats").is_dir():
        return rel.parent/"contrats"
    if "Charges" not in rel.parts:
        return rel
    labels=rules.get(rel.parts[0],{})
    matches=[name for name,words in labels.items() if any(re.search(r"\b"+re.escape(plain(w))+r"\b",plain(text)) for w in words)]
    if not matches:
        return rel
    if len(matches)>1 or Path(matches[0]).name!=matches[0] or matches[0] in ("",".",".."):
        return None
    return rel/matches[0]

def extract(f):
    b=f.read_bytes()
    if not b or len(b)>31457280:
        raise ValueError()
    if b.startswith(b"%PDF-"):
        return subprocess.check_output(["/opt/homebrew/bin/pdftotext","-layout",str(f),"-"],timeout=30,stderr=subprocess.DEVNULL).decode(),".pdf"
    s=b.decode("utf-8-sig")
    if "<!" in s:
        raise ValueError()
    x=ET.fromstring(s)
    if x.tag.split("}")[-1] not in ("Invoice","CreditNote"):
        raise ValueError()
    name=x.findtext("./{*}AccountingCustomerParty/{*}Party/{*}PartyLegalEntity/{*}RegistrationName")
    if not name:
        raise ValueError()
    kind="Facture" if x.tag.endswith("Invoice") else "Avoir"
    return kind+"\nClient: "+name+"\nDate de facture: "+str(x.findtext("{*}IssueDate"))+"\n"+" ".join(x.itertext()),".xml"

def sha(b):
    return hashlib.sha256(b).hexdigest()

def store(root,rel,name,b):
    dest=root/rel
    if rel.is_absolute() or ".." in rel.parts or dest.resolve()!=dest or not dest.is_dir():
        raise ValueError("Dossier absent ou ambigu")
    h=sha(b)
    for f in dest.rglob("*"):
        if f.resolve()!=f or f.is_symlink() or f.suffix.lower()!=Path(name).suffix.lower() or not f.is_file():
            continue
        if f.stat().st_size==len(b) and sha(f.read_bytes())==h:
            return f
    name=re.sub(r"[^a-zA-Z0-9_ .-]","_",Path(name).stem)[:96].strip(" .") or "piece"
    ext=".pdf" if b.startswith(b"%PDF-") else ".xml"
    target=dest/(name+"_"+h[:12]+ext)
    with tempfile.NamedTemporaryFile(dir=dest,prefix=".classement-") as tmp:
        tmp.write(b)
        tmp.flush()
        os.fsync(tmp.fileno())
        os.link(tmp.name,target)
    if sha(target.read_bytes())!=h:
        raise IOError()
    return target

def save(path,data):
    tmp=path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data,ensure_ascii=False))
    tmp.replace(path)

def mail(cfg,mid,tmp):
    return json.loads(subprocess.check_output(["osascript",str(BASE/"reception.applescript"),cfg["account"],cfg["address"],str(mid),tmp],timeout=150))

def collect(cfg):
    root=Path(cfg["root"])
    state=BASE/"etat.json"
    data=json.loads(state.read_text())
    seen=set(data["ids"])
    pending=[i for i in mail(cfg,0,"") if i not in seen]
    failures=0
    for mid in sorted(pending)[:50]:
        try:
            with tempfile.TemporaryDirectory() as tmp:
                for pos,name,ok in mail(cfg,mid,tmp):
                    k=f"{mid}:{pos}"
                    item=dict(id=k,name=name[:255],kind="À examiner")
                    data["pieces"][k]=item
                    if not ok:
                        continue
                    f=Path(tmp)/str(pos)
                    try:
                        t,ext=extract(f)
                        hit=destination(t,cfg["companies"])
                    except (ValueError,ET.ParseError,subprocess.SubprocessError):
                        continue
                    if hit and name.lower().endswith(ext):
                        rel,kind=hit
                        rel=subdivision(root,rel,t,cfg.get("buildings",{}))
                        if rel is None or not (root/rel).is_dir():
                            continue
                        file=store(root,rel,name,f.read_bytes())
                        item.update(kind=kind,company=rel.parts[0],file=str(file.relative_to(root)))
            data["ids"].append(mid)
        except Exception:
            failures+=1
        save(state,data)
    rows=[dict(id=v["id"],name=v["name"],kind=v["kind"]) for v in data["pieces"].values() if v.get("company")==cfg["pilot"]]
    save(BASE/"facturier.json",dict(version=1,societyId=cfg["sid"],rows=rows))
    save(BASE/"a-verifier.json",[v for v in data["pieces"].values() if "file" not in v])
    print("Mail",len(pending),"en attente au départ,",len(rows),"pièces pilote,",failures,"erreurs",flush=True)
    return failures

if __name__=="__main__":
    os.umask(0o077)
    lock=open(BASE/"execution.lock","a")
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    cfg=json.loads((BASE/"config.json").read_text())
    print(dt.datetime.now().isoformat(),flush=True)
    try:
        errors=collect(cfg)
    except Exception as e:
        print("Mail indisponible",type(e).__name__,flush=True)
        errors=1
    result=subprocess.run([cfg["node"],str(BASE/"ventes.mjs")],timeout=900)
    raise SystemExit(int(bool(errors or result.returncode)))

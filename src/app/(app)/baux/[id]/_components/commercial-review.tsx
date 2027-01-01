"use client";

import { AllocationCheck, EvidenceCheck, RevisionCheck } from "@/components/charge-checks";
import { HistoryAccessPanel } from "@/components/history-access-panel";
import { inspectSplit, splitTrial } from "@/actions/split-trial";
import { Fingerprint, PeriodShares } from "@/components/baux/evidence";
import { useState } from "react";
import { dossierFields, splitExpense, type Dossier, fields, reviewExpense, type Amounts, type Clause } from "@/lib/commercial-review";
import type { ContractData } from "./lease-detail-tabs";

const euros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const amount = (cents: number) => euros.format(cents / 100);
const control = "mt-1 block w-full rounded-md border bg-background px-3 py-2 text-sm";

export function CommercialReview({ contract, trial }: { trial?: Trial; contract: Pick<ContractData,
  "indexType" | "baseIndexQuarter" | "rentFreeMonths" | "revisionFrequency"> }) {
  const [shared, setShared] = useState(false);
  return (
    <details className="rounded-xl border bg-card p-5 text-sm">
      <summary className="cursor-pointer font-semibold">Simuler une régularisation commerciale</summary>
      <div className="mt-4 space-y-4">
        <label>Type de dépense
          <select className={control} value={shared ? "shared" : "local"}
            onChange={e => setShared(e.target.value === "shared")}>
            <option value="local">Un local après ventilation</option>
            <option value="shared">Dépense commune à deux locaux</option>
          </select>
        </label>
        <p>Changer de type ou quitter l’onglet efface la saisie non enregistrée. Aucune régularisation ni facture.</p>
        <p className="rounded-md bg-muted p-3">
          Franchise de loyer · {contract.rentFreeMonths == null ? "à vérifier" : contract.rentFreeMonths + " mois"}.
          {" "}Vérifiez séparément si elle couvre les charges.
          {" "}Indice · {contract.indexType ? [contract.indexType, contract.baseIndexQuarter || "trimestre à vérifier",
            "périodicité à confirmer (" + contract.revisionFrequency + " mois)"].join(" · ") : "à vérifier"}.
          {" "}Aucune indexation appliquée ici.
        </p>
        <ExpenseForm trial={trial} key={String(shared)} shared={shared} />
      </div>
    </details>
  );
}

type Trial = {societyId:string; leaseId:string};
function ExpenseForm({ shared,trial }: { shared: boolean; trial?:Trial }) {
  const [inspection, setInspection] = useState<Exclude<Awaited<ReturnType<typeof inspectSplit>>, { denied: boolean }>>();
  const [version,setVersion]=useState({key:"",revision:0});
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  const [values, setValues] = useState<Amounts>({
    total: "", excluded: "0", vacant: "0", disputed: "0", share: "", provisions: "",
  });
  const [reference, setReference] = useState("");
  const [clause, setClause] = useState<Clause>("pending");
  const [file, setFile] = useState<Dossier>({
    clause: "", effective: "", amendment: "", amended: "", expense: "", incurred: "",
    proof: "", first: "", second: "", weight: "",
  });
  async function persist(save:boolean) {
    if(!trial || busy) return;
    setInspection(undefined);
    setBusy(true);
    try {
      const result=await splitTrial({...trial,expense:file.expense,revision:version.key===file.expense?version.revision:0},
        save ? {file,values:{...values,provisions:""}} : undefined);
      if ("error" in result) { setMessage(result.error ?? "Impossible de poursuivre."); return; }
      setValues(result.data.values);
      setFile(result.data.file);
      setVersion({key:result.data.file.expense,revision:result.revision});
      setMessage((save ? "Simulation enregistrée" : "Simulation retrouvée")+" · version "+result.revision);
    } catch { setMessage("Contrôlez la référence et vos droits."); }
    finally { setBusy(false); }
  }
  const [offset,setOffset]=useState(0);
  async function inspect(before?: number, page=0) {
    if (!trial || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const current = "error" in splitExpense(values, file) ? undefined : { file, values:{...values, provisions:""} };
      const response = await inspectSplit({...trial, expense:file.expense, revision:0}, current, before, page);
      if ("denied" in response) {
        setInspection(undefined);
        setMessage("Accès refusé. Vérifiez vos droits Baux, Charges et Documents.");
        return;
      }
      if (!before) setOffset(page);
      setInspection(previous => page && previous ? {...previous, matches:response.matches,limited:response.limited} : before && previous
        ? {...previous, versions:[...previous.versions, ...response.versions], next:response.next}
        : response);
      if (!before) setMessage(current ? "Comparaison avec la saisie actuelle." :
        response.versions.length ? "Comparaison avec la version enregistrée. Saisie incomplète." :
        "Aucune version retrouvée. Complétez la saisie pour comparer.");
    } catch {
      setInspection(undefined);
      setMessage("Consultation indisponible. Vérifiez le dossier et vos droits.");
    } finally { setBusy(false); }
  }
  const result = shared ? splitExpense(values, file) : reviewExpense(values, clause, reference);
  const form = (
    <>
      {shared ? <p>Une dépense, une clé constante. Saisissez les déductions sans chevauchement.
        Le taux est une hypothèse à vérifier sur pièces. Ne reportez pas la dépense une seconde fois.</p>
        : <p>Pour un seul local et une période à clé constante, saisissez la dépense déjà ventilée entre locaux.
          Déduisez chaque poste une seule fois.</p>}
        <fieldset disabled={busy} onChange={()=>{setMessage(""); setInspection(undefined);}} className="grid gap-3 sm:grid-cols-2">
          {shared ? (Object.keys(dossierFields) as (keyof typeof dossierFields)[]).map(key => (
            <label key={key}>{dossierFields[key]}
              <input autoComplete="off" className={control} maxLength={160}
                type={["effective", "amended", "incurred"].includes(key) ? "date" : "text"}
                inputMode={key === "weight" ? "decimal" : undefined}
                value={file[key]} onChange={e => {
                  const next={ ...file, [key]: e.target.value };
                  if(key==="proof" || key==="expense")delete next.proofVersion;
                  if(key==="clause" || key==="effective" || key==="expense")delete next.clauseVersion;
                  setFile(next);
                }} />
            </label>
          )) : <>
          <label>Version du bail, clause, pièce et période
            <input autoComplete="off" className={control} maxLength={160} value={reference}
              onChange={e => setReference(e.target.value)} />
          </label>
          <label>Répartition après vérification
            <select className={control} value={clause} onChange={e => setClause(e.target.value as Clause)}>
              <option value="pending">À qualifier</option>
              <option value="confirmed">Part locataire confirmée</option>
              <option value="owner">Bailleur seul, franchise comprise</option>
            </select>
          </label>
          </>}
          {(Object.keys(fields) as (keyof Amounts)[]).filter(key => !shared || key !== "provisions").map(key => (
            <label key={key}>{shared && key === "total" ? "Dépense commune (€ HT)"
              : shared && key === "share" ? "Taux récupérable supposé (%)" : fields[key]}
              <input autoComplete="off" className={control} inputMode="decimal" maxLength={12}
                disabled={key === "share" && clause === "owner"}
                value={key === "share" && clause === "owner" ? "0" : values[key]} onChange={e => setValues({ ...values, [key]: e.target.value })} />
            </label>
          ))}
        </fieldset>
        {shared && <>
          <EvidenceCheck key={file.expense} expense={file.expense} proof={file.proof}/>
          <RevisionCheck key={"revision-"+file.expense}/>
          {"first" in result && typeof result.total === "number" && <AllocationCheck key={JSON.stringify([file.expense,file.first,file.second])} total={result.total}/>}
        </>}
        {shared && <fieldset className="space-y-2" disabled={busy}>
          <legend>Identifier les versions sur cet appareil</legend>
          {(["proofVersion","clauseVersion"] as const).map(field=><Fingerprint key={field}
            onBusy={setBusy} name={field==="proofVersion"?"Justificatif":"Clause signée"} value={file[field]}
            onChange={hash=>{setInspection(undefined);setFile(old=>({...old,[field]:hash}));}}/>)}
          <p>Les fichiers restent locaux. Seules les empreintes accompagnent la simulation en recette. Sans empreinte, version non vérifiée.</p>
        </fieldset>}
        {shared && trial && <div className="flex flex-wrap gap-3">
          <button type="button" disabled={busy || !file.expense.trim()} onClick={()=>persist(false)}>Retrouver par référence</button>
          <button type="button" disabled={busy || "error" in result} onClick={()=>persist(true)}>Conserver en recette fictive</button>
          <button type="button" disabled={busy || !file.expense.trim()} onClick={()=>inspect()}>Comparer et consulter les versions</button>
          <span role="status">{message}</span>
        </div>}
        {inspection && trial && <section className="space-y-2 rounded-md border p-3 text-sm">
          {inspection.matches.length > 0 && <>
            <strong>Dépenses à rapprocher sur ce bail</strong>
            <p>Vérifiez les pièces avant de décider. Aucune fusion ni correction automatique.</p>
            {inspection.matches.map(m => <div key={m.expense} className="border-t pt-2">
              <p>{m.expense} · version {m.revision} · {m.date} · {m.total} € HT</p>
              <p>Concordances · {m.same.join(", ")}</p>
              <p>Différences · {m.different.join(", ")}</p>
            </div>)}
          </>}
          {!inspection.matches.length && (inspection.versions.length > 0 || !("error" in result)) &&
            <p>Aucune concordance repérée dans cette tranche du bail. Vérifiez aussi les références des pièces.</p>}
          <p>Tranche {offset/200+1} · 200 autres références au maximum. Après un changement de dossier, recommencez depuis la première tranche.</p>
          {offset>0 && <button type="button" className="mr-3 underline" disabled={busy} onClick={()=>inspect(undefined,offset-200)}>Références précédentes</button>}
          {inspection.limited && <button type="button" className="underline" disabled={busy} onClick={()=>inspect(undefined,offset+200)}>Comparer les références suivantes</button>}
          {inspection.versions.map(({ revision, recorded, file:f, values:v }, i) => <details key={revision}>
            <summary className="cursor-pointer">Version {revision} · {i === 0 ? "courante" : "antérieure"} · {new Date(recorded).toLocaleString("fr-FR", {timeZone:"Europe/Paris"})}</summary>
            {inspection.versions[i+1] && <SplitChanges previous={inspection.versions[i+1]} current={{file:f,values:v}}/>}
            <p className="break-all">Justificatif · {f.proofVersion??"version inconnue"} · Clause · {f.clauseVersion??"version inconnue"}</p>
            {((file.proofVersion && file.proofVersion!==f.proofVersion)||(file.clauseVersion && file.clauseVersion!==f.clauseVersion)) && <strong>Version différente ou absente · calcul à revoir.</strong>}
            <p>{f.expense} · {f.incurred} · {v.total} € HT · justificatif {f.proof}</p>
            <p>Clause {f.clause} du {f.effective} · avenant {f.amendment} du {f.amended}</p>
            <p>{f.first} ({f.weight} %) et {f.second} (solde) · taux supposé {v.share} %</p>
            <p>Exclus {v.excluded} € · vacance {v.vacant} € · contestation {v.disputed} €</p>
          </details>)}
          {inspection.next && <button type="button" disabled={busy} onClick={()=>inspect(inspection.next)}>Versions plus anciennes</button>}
        </section>}
        <div aria-live="polite" className="space-y-2 rounded-md bg-muted p-3 tabular-nums">
          {"error" in result ? result.error : "first" in result ? <>
            <p>Vacance incluse dans la part bailleur · {amount(result.vacant)}.
              {" "}Part bailleur totale · {amount(result.owner)}</p>
            <p>Contestation en attente · {amount(result.disputed)}</p>
            <strong>Total ventilé selon l’hypothèse · {amount(result.total)}</strong>
            <PeriodShares key={JSON.stringify([file.expense,result.total])} total={result.total} lots={result.first+result.second}/>
            <p>{file.first} ({file.weight} %) · {amount(result.first)}</p>
            <p>{file.second} ({(result.secondWeight / 100).toLocaleString("fr-FR")} %) · {amount(result.second)}</p>
          </> : <>
            <p>Base après déductions · {amount(result.eligible)}
              {result.known && (clause === "confirmed" ? " × " + values.share + " %" : " × 0 %")}</p>
            <p>Locataire · {amount(result.tenant)} · Bailleur, vacance incluse · {amount(result.owner)}
              {" "}· En attente · {amount(result.pending)}</p>
            <strong>{result.balance === null
              ? (result.known ? "Contestation en cours, solde suspendu." : "Vérifiez la clause et renseignez la référence avant de calculer le solde.")
              : result.balance === 0 ? "Provisions équilibrées" :
                (result.balance > 0 ? "Complément estimé · " : "Excédent de provisions · ") + amount(Math.abs(result.balance))}</strong>
          </>}
        </div>
    </>
  );
  // Couvrir aussi les montants et le justificatif chargés dans la saisie.
  return trial && (version.revision > 0 || inspection)
    ? <HistoryAccessPanel societyId={trial.societyId} view="versions">{form}</HistoryAccessPanel>
    : form;
}

type SavedSplit = {file:Dossier; values:Omit<Amounts,"provisions">};
function SplitChanges({previous,current}:{previous:SavedSplit;current:SavedSplit}) {
  const allocations = ({file,values}:SavedSplit) => {
    const r = splitExpense(values,file);
    if ("error" in r) return null;
    return {total:r.total, lines:new Map([[file.first.trim(),r.first],[file.second.trim(),r.second]])};
  };
  const old = allocations(previous), now = allocations(current);
  if (!old || !now) return <p>Comparaison indisponible pour ces versions.</p>;
  const labels = new Set([...old.lines.keys(),...now.lines.keys()]);
  return <div>
    {(["total","vacant","excluded","disputed","share"] as const).map(k=>{
      const a=Number(previous.values[k].replace(",",".")), b=Number(current.values[k].replace(",","."));
      const names={total:"Dépense",vacant:"Vacance",excluded:"Exclusions",disputed:"Contestation",share:"Taux"};
      return a===b?null:<p key={k}>{names[k]} · {a} → {b} · {k==="share"?(b-a).toFixed(2)+" points":amount(Math.round(b*100)-Math.round(a*100))}</p>;
    })}
    {previous.file.proofVersion!==current.file.proofVersion || previous.file.clauseVersion!==current.file.clauseVersion ? <p>Pièce ou clause modifiée · à revoir.</p>:null}
    <p>Variation ventilée depuis la version précédente · {amount(now.total-old.total)}</p>
    {Array.from(labels,lot=>{
      const before = old.lines.get(lot), after = now.lines.get(lot);
      if (before===after) return null;
      return <p key={lot}>{before===undefined?"Ajout":after===undefined?"Retrait":"Modification"} · {lot} · {amount((after??0)-(before??0))}</p>;
    })}
  </div>;
}

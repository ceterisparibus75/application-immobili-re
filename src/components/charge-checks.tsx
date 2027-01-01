"use client";
import {useState} from "react";
import {cents, remaining, revisions, type Line} from "@/lib/management-review";

const style = "min-w-0 w-full rounded border bg-background p-2";
const money = (n:number) => (n/100).toLocaleString("fr-FR",{style:"currency",currency:"EUR"});
const line = {ref:"",before:"",after:""};

export function RevisionCheck({expected}:{expected?:number}) {
  const [lines,set] = useState<Line[]>([line]);
  const result = revisions(lines);
  return <details className="space-y-2 rounded border p-3">
    <summary className="cursor-pointer">Expliquer la variation ligne par ligne</summary>
    <p>Recopiez les lignes des deux versions avec une référence unique. Laissez vide le côté absent.
      Avoirs et provisions en négatif. Saisie temporaire en euros.</p>
    {lines.map((l,i)=><div className="grid gap-2 sm:grid-cols-3" key={i}>
      {(["ref","before","after"] as const).map((k,j)=><label key={k}>{["Ligne","Avant (€)","Après (€)"][j]} {i+1}
        <input className={style} value={l[k]} maxLength={100} autoComplete="off"
          onChange={e=>set(lines.map((v,n)=>n===i?{...l,[k]:e.target.value}:v))}/></label>)}
    </div>)}
    <button type="button" className="underline" onClick={()=>set([...lines,line])}>Ajouter une ligne</button>
    <div aria-live="polite">{!result ? "Vérifiez les références uniques et les montants." : <>
      {result.entries.map(r=><p key={r.ref}>{r.label} · {r.ref} · {money(r.change)}</p>)}
      <strong>Variation saisie · {money(result.delta)}</strong>
      {expected !== undefined && <p>Écart avec la variation du solde à expliquer · {money(expected-result.delta)}</p>}
    </>}</div>
  </details>;
}

const empty = {ref:"",amount:""};
function Assignments({total, credit=false}:{total:number;credit?:boolean}) {
  const [rows,set] = useState([empty]);
  const r = remaining(total,rows);
  return <div className="space-y-2">
    {rows.map((row,i)=><div className="grid gap-2 sm:grid-cols-2" key={i}>
      <label>{credit?"Référence d’imputation":"Lot et titulaire"} {i+1}
        <input autoComplete="off" maxLength={120} className={style} value={row.ref}
          onChange={e=>set(rows.map((v,n)=>i===n?{...v,ref:e.target.value}:v))}/></label>
      <label>{credit?"Imputé":"Affecté"} {i+1} (€)
        <input className={style} inputMode="decimal" value={row.amount}
          onChange={e=>set(rows.map((v,n)=>i===n?{...v,amount:e.target.value}:v))}/></label>
    </div>)}
    <button type="button" className="underline" onClick={()=>set([...rows,empty])}>{credit?"Ajouter une imputation":"Ajouter une affectation"}</button>
    <p role="status">{r.left === undefined ? r.error : (credit?"Reste sur avoir · ":"Reste à affecter · ")+money(r.left)}</p>
  </div>;
}

export function AllocationCheck({total}:{total:number}) {
  return <details className="space-y-2 rounded border p-3"><summary className="cursor-pointer">Contrôler les affectations par titulaire</summary>
    <p>Sur {money(total)} récupérables selon la simulation, hors contestation et part bailleur.
      Saisissez les affectations déjà constatées, une ligne par couple lot et titulaire. Contrôle temporaire.</p>
    {total ? <Assignments total={total}/> : "Reste à affecter · 0 €"}
  </details>;
}

export function EvidenceCheck({expense,proof}:{expense:string;proof:string}) {
  const [unreadable,setUnreadable] = useState(false);
  const [disputed,setDisputed] = useState(false);
  const [credit,setCredit] = useState("");
  const [origin,setOrigin] = useState("");
  const [value,setValue] = useState("");
  const linked = expense.trim() && origin.trim()===expense.trim();
  return <details className="space-y-2 rounded border p-3">
    <summary className="cursor-pointer">Vérifier la pièce et rapprocher un avoir</summary>
    <p>Contrôles temporaires, sans déduction ni enregistrement. Vérifiez les réserves avant de conserver une simulation.</p>
    {!proof.trim() ? <p>Pièce absente · retrouver l’original.</p> : <>
      <label><input type="checkbox" checked={unreadable} onChange={e=>setUnreadable(e.target.checked)}/> Pièce illisible</label>
      {unreadable && <p>Obtenir une copie lisible puis décocher après contrôle.</p>}
    </>}
    <label className="block"><input type="checkbox" checked={disputed} onChange={e=>setDisputed(e.target.checked)}/> Pièce contestée</label>
    {disputed && <p>Examiner le motif et vérifier le montant contesté séparément, même après remplacement.</p>}
    <p>Vérifiez un avoir à la fois. Changer sa référence ou son origine efface les imputations saisies.</p>
    <label>Référence de l’avoir<input className={style} value={credit} onChange={e=>setCredit(e.target.value)}/></label>
    <label>Dépense d’origine<input className={style} value={origin} onChange={e=>setOrigin(e.target.value)}/></label>
    <label>Valeur de l’avoir (€)<input className={style} value={value} onChange={e=>setValue(e.target.value)}/></label>
    {!linked ? <p>Origine à rapprocher de la dépense courante.</p> :
      !credit.trim() || credit.trim()===origin.trim() ? <p>Indiquez une référence d’avoir distincte.</p> :
      <Assignments key={JSON.stringify([credit,origin])} total={cents(value)} credit/>}
  </details>;
}

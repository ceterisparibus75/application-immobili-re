"use client";

import {PageReader} from "@/components/dataroom/page-reader";
import {InvestorSpace} from "@/components/dataroom/investor-space";
import {CommercialPortal} from "@/components/dataroom/dataroom-commercial-portal";
import {GuestWorkspace} from "@/components/dataroom/guest-workspace";
import type {Presentation} from "@/lib/dataroom-workspace";
import { downloadReceipt, type Receipt } from "@/lib/dataroom-nda";
import { roomCategory, roomIndex, matchesIndex } from "@/lib/dataroom-index";
import { useState } from "react";
import Image from "next/image";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FileText, ExternalLink, Lock, Loader2, Download } from "lucide-react";
import { formatFileSize } from "@/lib/file-size";

const PURPOSE_LABELS: Record<string, string> = {
  VENTE: "Vente",
  AUDIT: "Audit",
  FINANCEMENT: "Financement",
  DUE_DILIGENCE: "Due diligence",
  AUTRE: "Autre",
};

type Meta = {
  presentation?:Presentation;
  name: string;
  description: string | null;
  purpose: string | null;
  expiresAt: Date | null;
  hasPassword: boolean;
  accessMode: string;
  allowDownload: boolean;
  watermarkEnabled: boolean;
  ndaRequired: boolean;
  docuSign?: boolean;
  english?: boolean;
  qnaEnabled: boolean;
  branding: unknown;
  society: { name: string; logoUrl: string | null };
};

type ApiDocument = {
  previewEnabled?:boolean;
  onDemand?: boolean;
  section?: string;
  id: string;
  fileName: string;
  fileSize: number | null;
  mimeType: string | null;
  category: string | null;
  description: string | null;
  signedUrl: string | null;
  sortOrder: number;
  allowDownload: boolean;
  watermarkEnabled: boolean;
};

type Branding = {
  logoUrl?: string;
  accentColor?: string;
  welcomeTitle?: string;
  welcomeMessage?: string;
};

function readBranding(value: unknown): Branding {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Branding) : {};
}

export function DataroomShareClient({ token, meta: initial }: {
  token: string;
  meta: Pick<Meta, "hasPassword" | "accessMode" | "ndaRequired" | "docuSign" | "english">;
}) {
  const [meta, setMeta] = useState<Meta>({
    ...initial, name: "", description: null, purpose: null,
    expiresAt: null, society: { name: "", logoUrl: null }, branding: null,
    allowDownload: false, watermarkEnabled: true, qnaEnabled: false,
  });
  const [phase, setPhase] = useState<"form" | "loading" | "documents" | "error">("form");
  const [password, setPassword] = useState("");
  const [viewerName, setViewerName] = useState("");
  const [viewerEmail, setViewerEmail] = useState("");
  const [ndaAccepted, setNdaAccepted] = useState(false);
  // Mode « E-mail requis » : adresse confirmée par un code (revue de sécurité du 20/12/2026).
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [agreement, setAgreement] = useState("");
  const signing = meta.ndaRequired ? { signer: viewerName.trim(), agreement, consent: ndaAccepted } : {};
  const emailRequired = meta.ndaRequired || meta.accessMode === "EMAIL_REQUIRED";
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [ceremonyToken,setCeremonyToken]=useState("");
  const [ceremonyUrl,setCeremonyUrl]=useState("");
  const [ceremonyProgress,setCeremonyProgress]=useState("");
  const [signedBy,setSignedBy]=useState("");
  const [viewerToken, setViewerToken] = useState<string | null>(null);
  const [sendingCode, setSendingCode] = useState(false);
  const [codeInfo, setCodeInfo] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [documents, setDocuments] = useState<ApiDocument[]>([]);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const indexed = roomIndex(documents, (doc) => doc.section || roomCategory(doc.category));
  const visible = indexed.filter(
    ({ item, index, section }) =>
      (!category || section === category) &&
      matchesIndex(search, index, item.fileName, section, item.description ?? ""),
  );
  const [allowDownload, setAllowDownload] = useState(meta.allowDownload);
  const [watermarkEnabled, setWatermarkEnabled] = useState(meta.watermarkEnabled);
  const branding = readBranding(meta.branding);
  const logoUrl = branding.logoUrl || meta.society.logoUrl;

  function passwordHeaders(): Record<string, string> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (meta.hasPassword && password) headers["x-dataroom-password"] = password;
    if (receipt) headers["x-nda-receipt"] = receipt.id;
    return headers;
  }

  const [questions, setQuestions] = useState<{ category: string; question: string; answer?: string }[]>([]);
  const [canContribute, setCanContribute] = useState(false);
  const [notice, setNotice] = useState("");
  async function submitFile(file: File) {
    setNotice("");
    setErrorMsg("");
    setBusy(true);
    try {
      const headers = passwordHeaders();
      delete headers["Content-Type"];
      if (viewerToken) headers["x-viewer-token"] = viewerToken;
      const body = new FormData();
      body.append("file", file);
      const response = await fetch("/api/dataroom/" + token, { method: "POST", headers, body });
      if (response.ok) setNotice(file.name + " déposé pour vérification.");
      else setErrorMsg((await response.json()).error ?? "Dépôt refusé");
    } catch {
      setErrorMsg("Dépôt non confirmé. Contactez le gestionnaire.");
    } finally {
      setBusy(false);
    }
  }
  const [canAsk, setCanAsk] = useState(false);
  const [text, setText] = useState("");
  const [piece, setPiece] = useState("");
  const [pageRef, pageNumber] = useState("");
  const [busy, setBusy] = useState(false);
  async function interact(kind: "question" | "view" | "download", doc?: ApiDocument) {
    const body=piece&&pageRef?"[p. "+pageRef+"] "+text:text;
    if(kind==="question"&&body.length>1500){setErrorMsg("1500 caractères maximum, référence incluse.");return}
    setBusy(true);
    setErrorMsg("");
    try {
      const headers = passwordHeaders();
      if (viewerToken) headers["x-viewer-token"] = viewerToken;
      const res = await fetch("/api/dataroom/" + token, {
        method: "POST",
        headers,
        body: JSON.stringify({ kind, documentId: doc?.id ?? piece, text: kind === "question" ? body : undefined }),
      });
      if (!res.ok) {
        setErrorMsg((await res.json()).error ?? "Demande refusée");
        return;
      }
      if (!doc) {
        setQuestions([
          ...questions,
          { question: body, category: documents.find((d) => d.id === piece)?.fileName ?? "Général" },
        ]);
        setText("");
        return;
      }
      const pdf = ["application/pdf","image/jpeg","image/png"].includes(res.headers.get("content-type")?.split(";")[0]??"");
      const a = document.createElement("a");
      a.href = pdf ? URL.createObjectURL(await res.blob()) : (await res.json()).url;
      a.rel = "noopener noreferrer";
      if (kind === "view") a.target = "_blank";
      else a.download = doc.fileName;
      a.click();
      if (pdf) setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    } catch {
      setErrorMsg("Opération non confirmée. Rechargez votre espace.");
    } finally {
      setBusy(false);
    }
  }
  async function requestCode() {
    setErrorMsg("");
    setCodeInfo("");
    setSendingCode(true);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setErrorMsg("Délai dépassé. La demande n’a pas été confirmée. Veuillez réessayer.");
      setSendingCode(false);
    }, 30_000);
    try {
      const res = await fetch(`/api/dataroom/${token}/email-code`, {
        method: "POST",
        headers: passwordHeaders(),
        signal: controller.signal,
        body: JSON.stringify({ ...signing, previewAgreement: meta.ndaRequired && !agreement, email: viewerEmail.trim() }),
      });
      const data = await res.json();
      if (controller.signal.aborted) return;
      if (!res.ok) {
        setErrorMsg(data.error ?? "Le code n'a pas pu être envoyé");
        return;
      }
      if (data.agreement) {
        setAgreement(data.agreement);
        setNdaAccepted(false);
        return;
      }
      setChallenge(data.challenge);
      setCode("");
      setCodeInfo(`Un code à 6 chiffres a été envoyé à ${viewerEmail.trim()}. Il expire dans 10 minutes.`);
    } catch {
      if (!controller.signal.aborted) setErrorMsg("Erreur réseau. Veuillez réessayer.");
    } finally {
      window.clearTimeout(timeout);
      // Une réponse tardive ne doit pas déverrouiller la demande suivante.
      if (!controller.signal.aborted) setSendingCode(false);
    }
  }

  async function ceremony(action:"refresh"|"start"|"signed") {
    setBusy(true);
    setErrorMsg("");
    if(action==="start")setCeremonyUrl("");
    try {
      const result=await fetch("/api/dataroom/"+token+"/envelope",{
        method:"POST",
        headers:{...passwordHeaders(),"x-viewer-token":ceremonyToken},
        body:JSON.stringify({action,signer:viewerName.trim()})
      });
      if(!result.ok){setErrorMsg((await result.json()).error??"Signature indisponible.");return;}
      if(action==="signed"){
        const a=document.createElement("a");
        a.href=URL.createObjectURL(await result.blob());
        a.download="accord-signe.pdf";
        a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),30000);
        return;
      }
      const data=await result.json();
      if(data.viewerToken) {
        setViewerToken(data.viewerToken);
        setSignedBy(data.signer);
        setCeremonyUrl("");
        await handleAccess(data.viewerToken,null);
      }else{
        if(data.url)setCeremonyUrl(data.url);
        setCeremonyProgress(data.status==="CREATING"?"Création en cours de vérification.":"En attente de toutes les signatures. Si vous avez déjà signé, vérifiez le statut après la contresignature.");
      }
    }catch{setErrorMsg("DocuSign indisponible. Réessayez la vérification.");}
    finally{setBusy(false);}
  }
  async function verifyCodeAndAccess() {
    if (!challenge) return;
    setErrorMsg("");
    setPhase("loading");
    try {
      const res = await fetch(`/api/dataroom/${token}/verify-email`, {
        method: "POST",
        headers: passwordHeaders(),
        body: JSON.stringify({ ...signing, email: viewerEmail.trim(), code: code.trim(), challenge }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error ?? "Code invalide");
        setPhase("form");
        return;
      }
      if(meta.docuSign){
        setCeremonyToken(data.viewerToken);
        setChallenge(null);
        setCode("");
        setPhase("form");
        return;
      }
      setViewerToken(data.viewerToken);
      setReceipt(data.receipt ?? null);
      await handleAccess(data.viewerToken, data.receipt);
    } catch {
      setErrorMsg("Erreur réseau. Veuillez réessayer.");
      setPhase("form");
    }
  }

  async function handleAccess(verifiedToken: string | null = viewerToken, proof: Receipt | null = receipt) {
    setPhase("loading");
    setErrorMsg("");

    const headers = passwordHeaders();
    if (proof) headers["x-nda-receipt"] = proof.id;
    if (!meta.ndaRequired && viewerName.trim()) headers["x-viewer-name"] = viewerName.trim().replace(/[^ -~À-ÿ]/g, " ");
    if (emailRequired) {
      if (verifiedToken) headers["x-viewer-token"] = verifiedToken;
    } else if (viewerEmail.trim()) {
      headers["x-viewer-email"] = viewerEmail.trim();
    }

    try {
      const res = await fetch(`/api/dataroom/${token}`, { headers });
      const data = await res.json();

      if (!res.ok) {
        if (data.requiresEmailVerification) {
          setViewerToken(null);
          setChallenge(null);
        }
        setErrorMsg(data.error ?? "Accès refusé");
        setPhase("form");
        return;
      }

      setQuestions(data.questions ?? []);
      setCanContribute(data.canContribute === true);
      setCanAsk(data.canAsk === true);

      setMeta({
        ...initial, name: data.name, description: data.description, purpose: data.purpose,
        expiresAt: data.expiresAt ? new Date(data.expiresAt) : null, society: data.society,
        presentation: data.presentation, branding: data.branding, allowDownload: data.allowDownload,
        watermarkEnabled: data.watermarkEnabled, qnaEnabled: false,
      });
      setDocuments(data.documents ?? []);
      setAllowDownload(data.allowDownload ?? meta.allowDownload);
      setWatermarkEnabled(data.watermarkEnabled ?? meta.watermarkEnabled);
      setPhase("documents");
    } catch {
      setErrorMsg("Erreur réseau. Veuillez réessayer.");
      setPhase("form");
    }
  }

  const [en,language]=useState(!!initial.english);
  const tr=(fr:string,english:string)=>en?english:fr;
  const auth=passwordHeaders();
  delete auth["Content-Type"];
  if(viewerToken)auth["x-viewer-token"]=viewerToken;
  const purposeLabel = meta.purpose ? (PURPOSE_LABELS[meta.purpose] ?? meta.purpose) : null;

  return (
    <div lang={en?"en":"fr"} className="min-h-screen bg-muted/30">
      <div className="max-w-3xl mx-auto px-4 py-8">
        {(initial.english !== undefined || meta.presentation) && <div className="mb-4 space-y-3">
          <div className="flex items-center justify-between text-sm"><span>{meta.presentation?.contact&&<a className="underline" href={"mailto:"+meta.presentation.contact}>{meta.presentation.contact}</a>}</span><button onClick={()=>language(v=>!v)} className="rounded-md border bg-card px-3 py-1">{en?"Français":"English"}</button></div>
          {meta.presentation?.cover&&<Image src={meta.presentation.cover} alt="" width={900} height={250} unoptimized className="max-h-56 w-full rounded-xl object-cover"/>}
        </div>}
        <div className="text-center mb-8">
          {logoUrl && (
            <Image
              src={logoUrl}
              alt=""
              width={160}
              height={48}
              unoptimized
              className="h-12 w-auto mx-auto mb-4 object-contain"
            />
          )}
          <h1 className="text-2xl font-bold tracking-tight">{(en&&meta.presentation?.heading)||branding.welcomeTitle || meta.name || tr("Espace documentaire sécurisé", "Secure document room")}</h1>
          <p className="text-muted-foreground text-sm mt-1">{meta.society.name}</p>
          {((en&&meta.presentation?.intro)||branding.welcomeMessage || meta.description) && (
            <p className="text-sm text-muted-foreground mt-2 max-w-lg mx-auto">
              {(en&&meta.presentation?.intro)||branding.welcomeMessage || meta.description}
            </p>
          )}
          <div className="flex items-center justify-center gap-3 mt-3">
            {purposeLabel && (
              <Badge variant="secondary" className="text-xs">
                {purposeLabel}
              </Badge>
            )}
            {meta.hasPassword && (
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <Lock className="h-3.5 w-3.5" />
                {tr("Espace protégé","Protected room")}
              </span>
            )}
          </div>
        </div>

        {/* Formulaire d'accès */}
        {phase==="form" && ceremonyToken && (
          <Card className="mb-6">
            <CardContent className="space-y-4 pt-6">
              <h2 className="font-semibold">Signature DocuSign</h2>
              <p className="text-sm">{viewerName} · {viewerEmail}</p>
              <p className="text-sm">{tr("Lisez le document dans DocuSign avant de signer. Revenez ensuite dans cet onglet pour confirmer l’accès.","Review the document in DocuSign before signing. Return here afterwards to confirm access.")}</p>
              {ceremonyProgress&&<p role="status" className="text-sm">{ceremonyProgress}</p>}
              {errorMsg&&<p role="alert" className="text-sm text-destructive">{errorMsg}</p>}
              <div className="flex flex-wrap gap-2">
                {ceremonyUrl?<Button asChild><a href={ceremonyUrl} target="_blank" rel="noopener noreferrer" onClick={()=>setTimeout(()=>setCeremonyUrl(""),100)}>{tr("Ouvrir DocuSign ↗","Open DocuSign ↗")}</a></Button>:
                <Button disabled={busy} onClick={()=>ceremony("start")}>{ceremonyProgress?tr("Reprendre sur DocuSign","Resume signing"):tr("Préparer la signature","Prepare signature")}</Button>}
                <Button disabled={busy} variant="outline" onClick={()=>ceremony("refresh")}>{tr("Vérifier les signatures","Check signatures")}</Button>
                <Button disabled={busy} variant="ghost" onClick={()=>{setCeremonyToken("");setViewerToken(null);setCeremonyProgress("");setCeremonyUrl("");setErrorMsg("");}}>{tr("Changer d’identité","Change identity")}</Button>
              </div>
            </CardContent>
          </Card>
        )}
        {phase==="documents" && signedBy && <div className="mb-4 space-y-2 rounded-lg border p-4 text-sm">
          <p>Accord DocuSign signé par {signedBy}</p>
          <Button variant="outline" disabled={busy} onClick={()=>ceremony("signed")}>{tr("Télécharger mon accord signé","Download signed agreement")}</Button>
        </div>}
        {phase === "form" && !ceremonyToken && (
          <Card className="mb-6">
            <CardContent className="pt-6 space-y-4">
              {meta.hasPassword && (
                <div>
                  <Label htmlFor="dr-password">{tr("Mot de passe *","Password *")}</Label>
                  <Input
                    id="dr-password"
                    type="password"
                    disabled={sendingCode}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setAgreement("");
                      setNdaAccepted(false);
                      setChallenge(null);
                      setCode("");
                      setReceipt(null);
                      setViewerToken(null);
                    }}
                    placeholder={tr("Saisir le mot de passe","Enter password")}
                    onKeyDown={(e) => e.key === "Enter" && !emailRequired && handleAccess()}
                    autoFocus
                  />
                </div>
              )}
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-2">
                  {tr("Identifiez-vous","Identify yourself")}{" "}
                  {meta.accessMode === "EMAIL_REQUIRED" ? (
                    <span>*</span>
                  ) : (
                    <span className="font-normal">(optionnel)</span>
                  )}
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="dr-vname" className="text-xs">
                      {meta.ndaRequired || meta.docuSign ? tr("Prénom et nom *","Full name *") : tr("Votre nom","Your name")}
                    </Label>
                    <Input
                      id="dr-vname"
                      disabled={sendingCode}
                      value={viewerName}
                      onChange={(e) => {
                        setViewerName(e.target.value);
                        if (meta.ndaRequired) {
                          setNdaAccepted(false);
                          setViewerToken(null);
                          setReceipt(null);
                          setChallenge(null);
                          setCode("");
                        }
                      }}
                      placeholder="Jean Dupont"
                      className="h-8 text-sm"
                    />
                  </div>
                  <div>
                    <Label htmlFor="dr-vemail" className="text-xs">
                      {tr("Votre email","Your email")}
                    </Label>
                    <Input
                      id="dr-vemail"
                      type="email"
                      disabled={sendingCode}
                      value={viewerEmail}
                      onChange={(e) => {
                        setViewerEmail(e.target.value);
                        setAgreement("");
                        setReceipt(null);
                        setNdaAccepted(false);
                        setCode("");
                        // Adresse changée : le code et la vérification précédents ne valent plus.
                        setChallenge(null);
                        setViewerToken(null);
                      }}
                      placeholder="jean@exemple.com"
                      className="h-8 text-sm"
                    />
                  </div>
                </div>
                {emailRequired && (
                  <p className="text-xs text-muted-foreground mt-2">
                    {tr("Votre adresse sera confirmée par un code envoyé par email.","You will receive an email verification code.")}
                  </p>
                )}
              </div>
              {emailRequired && challenge && (
                <div>
                  <Label htmlFor="dr-code">{tr("Code reçu par email *","Email verification code *")}</Label>
                  <Input
                    id="dr-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    disabled={sendingCode}
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                    placeholder="123456"
                    onKeyDown={(e) =>
                      !meta.ndaRequired && e.key === "Enter" && code.length === 6 && verifyCodeAndAccess()
                    }
                  />
                  {codeInfo && (
                    <p role="status" className="text-xs text-muted-foreground mt-1">
                      {codeInfo}
                    </p>
                  )}
                  <button type="button" className="text-xs underline mt-1" onClick={requestCode} disabled={sendingCode}>
                    {tr("Renvoyer un code","Resend code")}
                  </button>
                </div>
              )}
              {meta.docuSign && <p className="text-sm rounded-lg border p-3">{tr("Signature DocuSign obligatoire. Le code confirme uniquement votre adresse e-mail. La signature aura lieu dans un nouvel onglet.","DocuSign is required. The code only verifies your email. Signing will open in a new tab.")}</p>}
              {meta.ndaRequired && agreement && (
                <section className="space-y-3 rounded-xl border bg-muted/40 p-4 text-sm">
                  <h2 className="font-semibold">{tr("Signature électronique simple","Simple electronic signature")}</h2>
                  <p className="whitespace-pre-line break-words">{agreement}</p>
                  <label className="flex items-start gap-2">
                    <Checkbox
                      disabled={sendingCode}
                      checked={ndaAccepted}
                      onCheckedChange={(v) => {
                        setNdaAccepted(v === true);
                        setViewerToken(null);
                        setChallenge(null);
                        setCode("");
                        setReceipt(null);
                      }}
                    />
                    <span>{tr("Je consens à signer cet accord sous le nom indiqué.","I agree to sign this agreement under the name shown.")}</span>
                  </label>
                  <p className="text-xs text-muted-foreground">
                    La signature est enregistrée avec votre nom, votre adresse vérifiée et la date lorsque vous
                    choisissez « Signer et accéder ». Un justificatif sera disponible.
                  </p>
                </section>
              )}
              {errorMsg && <p className="text-sm text-destructive bg-destructive/10 rounded px-3 py-2">{errorMsg}</p>}
              {emailRequired && !viewerToken && !challenge ? (
                <Button
                  onClick={requestCode}
                  className="w-full"
                  style={branding.accentColor ? { backgroundColor: branding.accentColor } : undefined}
                  disabled={
                    sendingCode ||
                    (meta.hasPassword && !password) ||
                    !viewerEmail.trim() ||
                    (!!meta.docuSign && !viewerName.trim()) || (meta.ndaRequired && !!agreement && (!ndaAccepted || !viewerName.trim()))
                  }
                >
                  {meta.ndaRequired ? (agreement ? tr("Recevoir mon code de signature","Send signing code") : tr("Lire l’accord de confidentialité","Read confidentiality agreement")) : tr("Recevoir un code par email","Send email code")}
                </Button>
              ) : (
                <Button
                  onClick={() => (emailRequired && !viewerToken ? verifyCodeAndAccess() : handleAccess())}
                  className="w-full"
                  style={branding.accentColor ? { backgroundColor: branding.accentColor } : undefined}
                  disabled={
                    (meta.hasPassword && !password) ||
                    sendingCode ||
                    (emailRequired && !viewerToken && code.length !== 6) ||
                    (!!meta.docuSign && !viewerName.trim()) || (meta.ndaRequired && (!ndaAccepted || !viewerName.trim()))
                  }
                >
                  {meta.ndaRequired && !viewerToken ? tr("Signer et accéder","Sign and access") : meta.docuSign?tr("Confirmer mon adresse","Verify email"):tr("Accéder aux documents","Access documents")}
                </Button>
              )}
            </CardContent>
          </Card>
        )}

        {/* Chargement */}
        {phase === "loading" && (
          <div className="flex flex-col items-center justify-center py-16 gap-3">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            <p className="text-sm text-muted-foreground">{tr("Chargement des documents...","Loading documents...")}</p>
          </div>
        )}

        {receipt && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card p-4 text-sm">
            <span>Accord signé par {receipt.signer}</span>
            <Button variant="outline" onClick={() => downloadReceipt(receipt)}>
              {tr("Télécharger mon accord signé","Download signed agreement")}
            </Button>
          </div>
        )}
        {/* Documents */}
        {phase === "documents" && (
          <div className="space-y-3">
            {token.startsWith("i-")&&viewerToken&&<>
              <CommercialPortal key={token} token={token} headers={auth} en={en}/>
              <GuestWorkspace token={token} headers={auth} documents={documents} en={en}/>
              <InvestorSpace en={en} token={token} headers={auth}/>
            </>}
            <div className="flex items-center justify-between mb-4">
              <p className="text-sm text-muted-foreground">
                {tr("Index invité","Document index")} · {documents.length} document{documents.length !== 1 ? "s" : ""}
              </p>
              {(watermarkEnabled || documents.some((doc) => doc.watermarkEnabled)) && (
                <Badge variant="outline" className="text-xs">
                  {tr("Filigrane activé","Watermark enabled")}
                </Badge>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="min-w-44 flex-1"
                aria-label="Rechercher une pièce"
                placeholder={tr("Rechercher par numéro ou par nom…","Search by number or name…")}
              />
              <select
                aria-label="Catégorie"
                className="max-w-full rounded-md border bg-background px-2 text-sm"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="">{tr("Toutes les catégories","All categories")}</option>
                {[...new Set(indexed.map((d) => d.section))].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </div>
            {errorMsg && (
              <p role="alert" className="text-destructive">
                {errorMsg}
              </p>
            )}
            {canContribute && (
              <div className="space-y-2 rounded-xl border bg-card p-4 text-sm">
                <label>
                  {tr("Déposer une pièce à vérifier · PDF, JPEG ou PNG jusqu’à 4 Mo","Upload for review · PDF, JPEG or PNG up to 4 MB")}
                  <Input
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png"
                    disabled={busy}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void submitFile(file);
                      e.target.value = "";
                    }}
                  />
                </label>
                <p role="status">{notice}</p>
              </div>
            )}
            {canAsk && (
              <details className="rounded-xl border bg-card p-4 text-sm">
                <summary className="cursor-pointer font-medium">{tr("Mes échanges privés","My private questions")} ({questions.length})</summary>
                {questions.map((q, i) => (
                  <div key={i} className="my-3 border-b pb-3">
                    <strong>{q.category}</strong>
                    <p>{q.question}</p>
                    <p className="text-muted-foreground">{q.answer ?? tr("En attente de réponse","Awaiting reply")}</p>
                  </div>
                ))}
                <select
                  className="my-2 w-full rounded border bg-background p-2"
                  aria-label="Pièce concernée"
                  value={piece}
                  onChange={(e) => {setPiece(e.target.value);pageNumber("")}}
                >
                  <option value="">{tr("Question générale","General question")}</option>
                  {documents.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.fileName}
                    </option>
                  ))}
                </select>
                {piece&&<Input className="mb-2" aria-label="Page" inputMode="numeric" placeholder={tr("Page (facultatif)","Page (optional)")} value={pageRef} onChange={e=>pageNumber(e.target.value.replace(/\D/g,"").slice(0,4))}/>}
                <Input
                  placeholder={tr("Votre question","Your question")}
                  value={text}
                  maxLength={1500}
                  onChange={(e) => setText(e.target.value)}
                />
                <Button className="mt-2" disabled={busy || text.trim().length < 3} onClick={() => interact("question")}>
                  Envoyer à l’équipe
                </Button>
              </details>
            )}
            {visible.length === 0 ? (
              <Card>
                <CardContent className="text-center py-12">
                  <FileText className="h-12 w-12 text-muted-foreground/30 mx-auto mb-3" />
                  <p className="text-sm text-muted-foreground">
                    {documents.length ? "Aucun résultat" : "Aucun document dans cette dataroom"}
                  </p>
                </CardContent>
              </Card>
            ) : (
              visible.map(({ item: doc, index, section }) => (
                <Card key={doc.id} id={"piece-"+doc.id}>
                  <CardContent className="flex flex-wrap items-center gap-2 py-3">
                    <span className="text-sm font-medium text-muted-foreground w-6 text-right shrink-0">{index}</span>
                    <FileText className="h-5 w-5 text-muted-foreground shrink-0" />
                    <div className="flex-1 min-w-32">
                      <p className="text-sm font-medium truncate">{doc.fileName}</p>
                      <p className="text-xs text-muted-foreground">
                        {section}
                        {doc.fileSize ? " · " + formatFileSize(doc.fileSize) : ""}
                      </p>
                      {doc.description && (
                        <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1">{doc.description}</p>
                      )}
                    </div>
                    {doc.previewEnabled&&<PageReader en={en} token={token} documentId={doc.id} fileName={doc.fileName} headers={auth}/>}
                    {doc.onDemand ? (
                      <div className="flex gap-1">
                        {!doc.previewEnabled&&<Button size="sm" variant="outline" disabled={busy} onClick={() => interact("view", doc)}>
                          {tr("Voir","View")}
                        </Button>}
                        <Button
                          size="sm"
                          aria-label="Télécharger"
                          disabled={busy}
                          onClick={() => interact("download", doc)}
                        >
                          <Download className="size-4" />
                        </Button>
                      </div>
                    ) : doc.signedUrl ? (
                      <div className="flex gap-1 shrink-0">
                        <a href={doc.signedUrl} target="_blank" rel="noopener noreferrer">
                          <Button variant="outline" size="sm" className="gap-1 h-8">
                            <ExternalLink className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline">{tr("Voir","View")}</span>
                          </Button>
                        </a>
                        {allowDownload && doc.allowDownload && (
                          <a href={doc.signedUrl} download={doc.fileName}>
                            <Button
                              aria-label="Télécharger"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              title="Télécharger"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </Button>
                          </a>
                        )}
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground shrink-0">
                        {!doc.previewEnabled&&(doc.allowDownload ? tr("Indisponible","Unavailable") : tr("Fiche uniquement","Details only"))}
                      </span>
                    )}
                  </CardContent>
                </Card>
              ))
            )}
          </div>
        )}

        <div className="text-center mt-8 text-xs text-muted-foreground">
          <p>{tr("Cet espace de partage est sécurisé et accessible uniquement via ce lien.","This protected room is accessible only through this link.")}</p>
        </div>
      </div>
    </div>
  );
}

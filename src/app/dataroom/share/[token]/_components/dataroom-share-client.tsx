"use client";

import { agreementText, downloadReceipt, type Receipt } from "@/lib/dataroom-nda";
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
  name: string;
  description: string | null;
  purpose: string | null;
  expiresAt: Date | null;
  hasPassword: boolean;
  accessMode: string;
  allowDownload: boolean;
  watermarkEnabled: boolean;
  ndaRequired: boolean;
  qnaEnabled: boolean;
  branding: unknown;
  society: { name: string; logoUrl: string | null };
};

type ApiDocument = {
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

export function DataroomShareClient({ token, meta }: { token: string; meta: Meta }) {
  const [phase, setPhase] = useState<"form" | "loading" | "documents" | "error">("form");
  const [password, setPassword] = useState("");
  const [viewerName, setViewerName] = useState("");
  const [viewerEmail, setViewerEmail] = useState("");
  const [ndaAccepted, setNdaAccepted] = useState(false);
  // Mode « E-mail requis » : adresse confirmée par un code (revue de sécurité du 20/12/2026).
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const agreement = agreementText(meta.society.name, meta.name);
  const signing = meta.ndaRequired ? { signer: viewerName.trim(), agreement, consent: ndaAccepted } : {};
  const emailRequired = meta.ndaRequired || meta.accessMode === "EMAIL_REQUIRED";
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");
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
  const [busy, setBusy] = useState(false);
  async function interact(kind: "question" | "view" | "download", doc?: ApiDocument) {
    setBusy(true);
    setErrorMsg("");
    try {
      const headers = passwordHeaders();
      if (viewerToken) headers["x-viewer-token"] = viewerToken;
      const res = await fetch("/api/dataroom/" + token, {
        method: "POST",
        headers,
        body: JSON.stringify({ kind, documentId: doc?.id ?? piece, text: kind === "question" ? text : undefined }),
      });
      if (!res.ok) {
        setErrorMsg((await res.json()).error ?? "Demande refusée");
        return;
      }
      if (!doc) {
        setQuestions([
          ...questions,
          { question: text, category: documents.find((d) => d.id === piece)?.fileName ?? "Général" },
        ]);
        setText("");
        return;
      }
      const pdf = res.headers.get("content-type")?.includes("application/pdf");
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
    try {
      const res = await fetch(`/api/dataroom/${token}/email-code`, {
        method: "POST",
        headers: passwordHeaders(),
        body: JSON.stringify({ ...signing, email: viewerEmail.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error ?? "Le code n'a pas pu être envoyé");
        return;
      }
      setChallenge(data.challenge);
      setCode("");
      setCodeInfo(`Un code à 6 chiffres a été envoyé à ${viewerEmail.trim()}. Il expire dans 10 minutes.`);
    } catch {
      setErrorMsg("Erreur réseau. Veuillez réessayer.");
    } finally {
      setSendingCode(false);
    }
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
      setDocuments(data.documents ?? []);
      setAllowDownload(data.allowDownload ?? meta.allowDownload);
      setWatermarkEnabled(data.watermarkEnabled ?? meta.watermarkEnabled);
      setPhase("documents");
    } catch {
      setErrorMsg("Erreur réseau. Veuillez réessayer.");
      setPhase("form");
    }
  }

  const purposeLabel = meta.purpose ? (PURPOSE_LABELS[meta.purpose] ?? meta.purpose) : null;

  return (
    <div className="min-h-screen bg-muted/30">
      <div className="max-w-2xl mx-auto px-4 py-8">
        {/* En-tête */}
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
          <h1 className="text-2xl font-bold tracking-tight">{branding.welcomeTitle || meta.name}</h1>
          <p className="text-muted-foreground text-sm mt-1">{meta.society.name}</p>
          {(branding.welcomeMessage || meta.description) && (
            <p className="text-sm text-muted-foreground mt-2 max-w-lg mx-auto">
              {branding.welcomeMessage || meta.description}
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
                Espace protégé
              </span>
            )}
          </div>
        </div>

        {/* Formulaire d'accès */}
        {phase === "form" && (
          <Card className="mb-6">
            <CardContent className="pt-6 space-y-4">
              {meta.hasPassword && (
                <div>
                  <Label htmlFor="dr-password">Mot de passe *</Label>
                  <Input
                    id="dr-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Saisir le mot de passe"
                    onKeyDown={(e) => e.key === "Enter" && !emailRequired && handleAccess()}
                    autoFocus
                  />
                </div>
              )}
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-2">
                  Identifiez-vous{" "}
                  {meta.accessMode === "EMAIL_REQUIRED" ? (
                    <span>*</span>
                  ) : (
                    <span className="font-normal">(optionnel)</span>
                  )}
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="dr-vname" className="text-xs">
                      {meta.ndaRequired ? "Prénom et nom *" : "Votre nom"}
                    </Label>
                    <Input
                      id="dr-vname"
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
                      Votre email
                    </Label>
                    <Input
                      id="dr-vemail"
                      type="email"
                      value={viewerEmail}
                      onChange={(e) => {
                        setViewerEmail(e.target.value);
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
                    Votre adresse sera confirmée par un code envoyé par email.
                  </p>
                )}
              </div>
              {emailRequired && challenge && (
                <div>
                  <Label htmlFor="dr-code">Code reçu par email *</Label>
                  <Input
                    id="dr-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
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
                    Renvoyer un code
                  </button>
                </div>
              )}
              {meta.ndaRequired && (
                <section className="space-y-3 rounded-xl border bg-muted/40 p-4 text-sm">
                  <h2 className="font-semibold">Signature électronique simple</h2>
                  <p className="whitespace-pre-line break-words">{agreement}</p>
                  <label className="flex items-start gap-2">
                    <Checkbox
                      checked={ndaAccepted}
                      onCheckedChange={(v) => {
                        setNdaAccepted(v === true);
                        setViewerToken(null);
                        setChallenge(null);
                        setCode("");
                        setReceipt(null);
                      }}
                    />
                    <span>Je consens à signer cet accord sous le nom indiqué.</span>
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
                    (meta.ndaRequired && (!ndaAccepted || !viewerName.trim()))
                  }
                >
                  {meta.ndaRequired ? "Recevoir mon code de signature" : "Recevoir un code par email"}
                </Button>
              ) : (
                <Button
                  onClick={() => (emailRequired && !viewerToken ? verifyCodeAndAccess() : handleAccess())}
                  className="w-full"
                  style={branding.accentColor ? { backgroundColor: branding.accentColor } : undefined}
                  disabled={
                    (meta.hasPassword && !password) ||
                    (emailRequired && !viewerToken && code.length !== 6) ||
                    (meta.ndaRequired && (!ndaAccepted || !viewerName.trim()))
                  }
                >
                  {meta.ndaRequired && !viewerToken ? "Signer et accéder" : "Accéder aux documents"}
                </Button>
              )}
            </CardContent>
          </Card>
        )}

        {/* Chargement */}
        {phase === "loading" && (
          <div className="flex flex-col items-center justify-center py-16 gap-3">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            <p className="text-sm text-muted-foreground">Chargement des documents...</p>
          </div>
        )}

        {receipt && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card p-4 text-sm">
            <span>Accord signé par {receipt.signer}</span>
            <Button variant="outline" onClick={() => downloadReceipt(receipt)}>
              Télécharger mon accord signé
            </Button>
          </div>
        )}
        {/* Documents */}
        {phase === "documents" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between mb-4">
              <p className="text-sm text-muted-foreground">
                Index invité · {documents.length} document{documents.length !== 1 ? "s" : ""}
              </p>
              {(watermarkEnabled || documents.some((doc) => doc.watermarkEnabled)) && (
                <Badge variant="outline" className="text-xs">
                  Filigrane activé
                </Badge>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="min-w-44 flex-1"
                aria-label="Rechercher une pièce"
                placeholder="Rechercher par numéro ou par nom…"
              />
              <select
                aria-label="Catégorie"
                className="max-w-full rounded-md border bg-background px-2 text-sm"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="">Toutes les catégories</option>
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
                  Déposer une pièce à vérifier · PDF, JPEG ou PNG jusqu’à 4 Mo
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
                <summary className="cursor-pointer font-medium">Mes échanges privés ({questions.length})</summary>
                {questions.map((q, i) => (
                  <div key={i} className="my-3 border-b pb-3">
                    <strong>{q.category}</strong>
                    <p>{q.question}</p>
                    <p className="text-muted-foreground">{q.answer ?? "En attente de réponse"}</p>
                  </div>
                ))}
                <select
                  className="my-2 w-full rounded border bg-background p-2"
                  aria-label="Pièce concernée"
                  value={piece}
                  onChange={(e) => setPiece(e.target.value)}
                >
                  <option value="">Question générale</option>
                  {documents.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.fileName}
                    </option>
                  ))}
                </select>
                <Input
                  placeholder="Votre question"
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
                <Card key={doc.id}>
                  <CardContent className="flex items-center gap-3 py-3">
                    <span className="text-sm font-medium text-muted-foreground w-6 text-right shrink-0">{index}</span>
                    <FileText className="h-5 w-5 text-muted-foreground shrink-0" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">{doc.fileName}</p>
                      <p className="text-xs text-muted-foreground">
                        {section}
                        {doc.fileSize ? " · " + formatFileSize(doc.fileSize) : ""}
                      </p>
                      {doc.description && (
                        <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1">{doc.description}</p>
                      )}
                    </div>
                    {doc.onDemand ? (
                      <div className="flex gap-1">
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => interact("view", doc)}>
                          Voir
                        </Button>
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
                            <span className="hidden sm:inline">Voir</span>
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
                        {doc.allowDownload ? "Indisponible" : "Fiche uniquement"}
                      </span>
                    )}
                  </CardContent>
                </Card>
              ))
            )}
          </div>
        )}

        <div className="text-center mt-8 text-xs text-muted-foreground">
          <p>Cet espace de partage est sécurisé et accessible uniquement via ce lien.</p>
        </div>
      </div>
    </div>
  );
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createBankAccount } from "@/actions/bank";
import { getGocardlessInstitutions, initiateOpenBanking, connectQonto } from "@/actions/bank-connection";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ArrowLeft, Building2, ExternalLink, Loader2, Lock, Search, Wifi } from "lucide-react";
import Link from "next/link";
import { useSociety } from "@/providers/society-provider";
import { toast } from "sonner";
import { checkNumberField, numberOr } from "@/lib/number-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";
import type { PowensConnector as GocardlessInstitution } from "@/lib/powens";

type Tab = "manuel" | "openbanking" | "qonto";

export default function NouveauComptePage() {
  const router = useRouter();
  const { activeSociety } = useSociety();
  const [tab, setTab] = useState<Tab>("manuel");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  // Champ fautif (attribut id) quand l'erreur lui est attribuable : aria-invalid.
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);

  // ─── Onglet Manuel ────────────────────────────────────────────────────────

  async function handleSubmitManuel(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!activeSociety) { setError("Aucune société sélectionnée"); return; }

    setError("");
    setErrorField(null);

    const formData = new FormData(e.currentTarget);
    const data = Object.fromEntries(formData.entries()) as Record<string, string>;

    // Solde saisi en texte (virgule et signe moins acceptés) : vide = 0.
    const balanceError = checkNumberField({ id: "initialBalance", label: "Solde initial", value: data.initialBalance ?? "" });
    if (balanceError) {
      setError(balanceError.message);
      setErrorField(balanceError.id);
      return;
    }

    setIsLoading(true);

    const result = await createBankAccount(activeSociety.id, {
      bankName: data.bankName!,
      accountName: data.accountName!,
      iban: data.iban!,
      initialBalance: numberOr(data.initialBalance ?? "", 0),
    });

    setIsLoading(false);

    if (result.success && result.data) {
      router.push(`/banque/${result.data.id}`);
    } else {
      setError(result.error ?? "Erreur inconnue");
    }
  }

  // ─── Onglet Open Banking ─────────────────────────────────────────────────

  const [institutions, setInstitutions] = useState<GocardlessInstitution[]>([]);
  const [loadingInstitutions, setLoadingInstitutions] = useState(false);
  const [institutionError, setInstitutionError] = useState<string | null>(null);
  const [institutionSearch, setInstitutionSearch] = useState("");
  const [selectedInstitution, setSelectedInstitution] = useState<GocardlessInstitution | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);

  async function loadInstitutions() {
    if (!activeSociety) return;
    setLoadingInstitutions(true);
    setInstitutionError(null);
    const result = await getGocardlessInstitutions(activeSociety.id);
    setLoadingInstitutions(false);
    if (result.success && result.data) {
      setInstitutions(result.data);
    } else {
      const msg = result.error ?? "Impossible de charger les banques";
      setInstitutionError(msg);
      toast.error(msg);
    }
  }

  async function handleConnectBank() {
    if (!activeSociety || !selectedInstitution) return;
    setIsConnecting(true);
    const result = await initiateOpenBanking(
      activeSociety.id,
      String(selectedInstitution.id),
      selectedInstitution.name
    );
    setIsConnecting(false);
    if (result.success && result.data) {
      window.location.href = result.data.authLink;
    } else {
      toast.error(result.error ?? "Erreur lors de la connexion");
    }
  }

  function normalizeSearch(s: string) {
    return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  }
  const filteredInstitutions = institutions.filter((i) => {
    if (!institutionSearch.trim()) return true;
    const q = normalizeSearch(institutionSearch);
    const name = normalizeSearch(i.name);
    const bic = (i.bic ?? "").toLowerCase();
    if (name.includes(q) || bic.includes(q)) return true;
    return q.split(/\s+/).some((word) => word.length >= 2 && (name.includes(word) || bic.includes(word)));
  });

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="flex items-center gap-4">
        <Button asChild aria-label="Retour" variant="ghost" size="icon">
          <Link href="/banque">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Nouveau compte bancaire</h1>
          <p className="text-muted-foreground">Ajout manuel ou connexion Open Banking</p>
        </div>
      </div>

      {/* Sélection du mode */}
      <div className="flex gap-2 border rounded-lg p-1 w-fit">
        <button
          onClick={() => setTab("manuel")}
          className={`flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
            tab === "manuel"
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Lock className="h-4 w-4" />
          Manuel
        </button>
        <button
          onClick={() => {
            setTab("openbanking");
            if (institutions.length === 0) loadInstitutions();
          }}
          className={`flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
            tab === "openbanking"
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Wifi className="h-4 w-4" />
          Open Banking
        </button>
        <button
          onClick={() => setTab("qonto")}
          className={`flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
            tab === "qonto"
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Building2 className="h-4 w-4" />
          Qonto
        </button>
      </div>

      {error && (
        <div id="bank-account-error" ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">
          {error}
        </div>
      )}

      {/* ─── Onglet Manuel ─────────────────────────────────────────────── */}
      {tab === "manuel" && (
        <form onSubmit={handleSubmitManuel} className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Informations du compte</CardTitle>
              <CardDescription className="flex items-center gap-1">
                <Lock className="h-3 w-3" />
                L&apos;IBAN est chiffré en AES-256-GCM
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="bankName">Banque *</Label>
                  <Input
                    id="bankName"
                    name="bankName"
                    placeholder="BNP Paribas, Crédit Agricole..."
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="accountName">Nom du compte *</Label>
                  <Input
                    id="accountName"
                    name="accountName"
                    placeholder="Compte courant SCI"
                    required
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="iban">IBAN *</Label>
                <Input
                  id="iban"
                  name="iban"
                  placeholder="FR76 XXXX XXXX XXXX XXXX XXXX XXX"
                  required
                  className="font-mono"
                />
                <p className="text-xs text-muted-foreground">
                  Les espaces sont ignorés automatiquement
                </p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="initialBalance">Solde initial (€)</Label>
                <Input
                  id="initialBalance"
                  name="initialBalance"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  defaultValue="0"
                  placeholder="0,00"
                  aria-invalid={errorField === "initialBalance" || undefined}
                  aria-describedby={errorField === "initialBalance" ? "bank-account-error" : undefined}
                />
                <p className="text-xs text-muted-foreground">
                  Solde au moment de l&apos;ouverture du suivi
                </p>
              </div>
            </CardContent>
          </Card>

          <div className="flex justify-end gap-3">
            <Button asChild variant="outline">
              <Link href="/banque">Annuler</Link>
            </Button>
            <Button type="submit" disabled={isLoading}>
              {isLoading ? (
                <><Loader2 className="h-4 w-4 animate-spin" />Création...</>
              ) : (
                "Créer le compte"
              )}
            </Button>
          </div>
        </form>
      )}

      {/* ─── Onglet Open Banking ────────────────────────────────────────── */}
      {tab === "openbanking" && (
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Wifi className="h-5 w-5 text-muted-foreground" />
                Connexion Open Banking (PSD2)
              </CardTitle>
              <CardDescription>
                Connectez directement votre compte bancaire pour importer vos transactions automatiquement.
              </CardDescription>
            </CardHeader>
          </Card>

          {loadingInstitutions ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : institutionError ? (
            <div className="rounded-md bg-destructive/10 p-4 text-sm text-destructive space-y-2">
              <p className="font-medium">Connexion Powens impossible</p>
              <p>{institutionError}</p>
              <p className="text-muted-foreground text-xs">Vérifiez que les variables GOCARDLESS_SECRET_ID et GOCARDLESS_SECRET_KEY sont correctement configurées.</p>
            </div>
          ) : (
            <>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  className="pl-10"
                  placeholder="Rechercher votre banque..."
                  value={institutionSearch}
                  onChange={(e) => setInstitutionSearch(e.target.value)}
                />
              </div>

              <div className="grid gap-2 max-h-80 overflow-y-auto">
                {filteredInstitutions.length === 0 && (
                  <p className="text-center text-sm text-muted-foreground py-8">
                    {institutions.length === 0
                      ? "Aucune banque disponible"
                      : "Aucun résultat — essayez l’acronyme (ex : LCL, BNP, CA, SG...)"}
                  </p>
                )}
                {filteredInstitutions.map((institution) => (
                  <button
                    key={institution.id}
                    onClick={() => setSelectedInstitution(institution)}
                    className={`flex items-center gap-3 p-3 rounded-lg border text-left transition-colors ${
                      selectedInstitution?.id === institution.id
                        ? "border-primary bg-primary/5"
                        : "border-border hover:bg-muted/50"
                    }`}
                  >
                    {institution.logo ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={institution.logo} alt={institution.name} className="h-8 w-8 object-contain" />
                    ) : (
                      <Building2 className="h-8 w-8 text-muted-foreground" />
                    )}
                    <div>
                      <p className="text-sm font-medium">{institution.name}</p>
                      <p className="text-xs text-muted-foreground">{institution.bic}</p>
                    </div>
                  </button>
                ))}
              </div>

              {selectedInstitution && (
                <div className="flex justify-end gap-3">
                  <Button
                    variant="outline"
                    onClick={() => setSelectedInstitution(null)}
                  >
                    Annuler
                  </Button>
                  <Button onClick={handleConnectBank} disabled={isConnecting}>
                    {isConnecting ? (
                      <><Loader2 className="h-4 w-4 animate-spin" />Connexion...</>
                    ) : (
                      <>
                        <ExternalLink className="h-4 w-4" />
                        Connecter {selectedInstitution?.name}
                      </>
                    )}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}
      {/* ─── Onglet Qonto ───────────────────────────────────────────────── */}
      {tab === "qonto" && (
        <QontoConnectForm
          societyId={activeSociety?.id ?? ""}
          onError={setError}
        />
      )}
    </div>
  );
}

// ─── Composant formulaire Qonto ─────────────────────────────────────────────

function QontoConnectForm({
  societyId,
  onError,
}: {
  societyId: string;
  onError: (msg: string) => void;
}) {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!societyId) {
      onError("Aucune société sélectionnée");
      return;
    }

    onError("");
    setIsLoading(true);

    const formData = new FormData(e.currentTarget);
    const qontoSlug = (formData.get("qontoSlug") as string).trim();
    const qontoSecretKey = (formData.get("qontoSecretKey") as string).trim();

    const result = await connectQonto(societyId, qontoSlug, qontoSecretKey);
    setIsLoading(false);

    if (result.success && result.data) {
      toast.success(
        `Qonto connecté — ${result.data.accountsCreated} compte${result.data.accountsCreated > 1 ? "s" : ""} importé${result.data.accountsCreated > 1 ? "s" : ""}`
      );
      router.push("/banque");
    } else {
      onError(result.error ?? "Erreur inconnue");
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Building2 className="h-5 w-5 text-muted-foreground" />
            Connexion Qonto
          </CardTitle>
          <CardDescription>
            Connectez votre compte Qonto pour importer automatiquement vos transactions.
            Les identifiants sont chiffrés en AES-256-GCM.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-md bg-muted/50 p-4 text-sm space-y-2">
            <p className="font-medium">Comment trouver vos identifiants API ?</p>
            <ol className="list-decimal list-inside space-y-1 text-muted-foreground">
              <li>Connectez-vous à <strong>app.qonto.com</strong></li>
              <li>Allez dans <strong>Paramètres &gt; Intégrations &gt; API</strong></li>
              <li>Copiez le <strong>slug</strong> (identifiant organisation) et la <strong>clé secrète</strong></li>
            </ol>
          </div>

          <div className="space-y-2">
            <Label htmlFor="qontoSlug">Slug organisation *</Label>
            <Input
              id="qontoSlug"
              name="qontoSlug"
              placeholder="mon-entreprise-123"
              required
              className="font-mono"
            />
            <p className="text-xs text-muted-foreground">
              Identifiant unique de votre organisation Qonto
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="qontoSecretKey">Clé secrète API *</Label>
            <Input
              id="qontoSecretKey"
              name="qontoSecretKey"
              type="password"
              placeholder="••••••••••••••••"
              required
              className="font-mono"
            />
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <Lock className="h-3 w-3" />
              Chiffrée en AES-256 — jamais stockée en clair
            </p>
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end gap-3">
        <Button asChild variant="outline">
          <Link href="/banque">Annuler</Link>
        </Button>
        <Button type="submit" disabled={isLoading}>
          {isLoading ? (
            <><Loader2 className="h-4 w-4 animate-spin" />Connexion...</>
          ) : (
            "Connecter Qonto"
          )}
        </Button>
      </div>
    </form>
  );
}

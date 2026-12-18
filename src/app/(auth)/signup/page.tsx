"use client";

import { Suspense, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, Mail, KeyRound, ArrowLeft } from "lucide-react";
import { registerUser } from "@/actions/register";

import { plans } from "@/components/landing/data";
import { resolveTrialPlan } from "@/lib/trial-plan";

function SignupForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const plan = resolveTrialPlan(searchParams.get("plan")?.toUpperCase());
  const offer = plans.find((item) => item.name.toUpperCase() === plan) ?? plans[0];
  const yearly = searchParams.get("billing") === "yearly";
  const planLabel = yearly
    ? `${offer.name} — ${offer.priceYearly}€/an`
    : `${offer.name} — ${offer.price}€/mois`;

  const [name, setName] = useState("");
  const [firstName, setFirstName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [accountExists, setAccountExists] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setAccountExists(false);
    setIsLoading(true);
    try {
      const result = await registerUser({
        email,
        name,
        firstName,
        plan,
      });
      if (result.success && result.data) {
        router.push(`/signup/confirm?email=${encodeURIComponent(result.data.email)}`);
      } else if (result.code === "ACCOUNT_EXISTS") {
        setAccountExists(true);
      } else {
        setError(result.error || "Une erreur est survenue");
      }
    } catch {
      setError("Une erreur est survenue");
    } finally {
      setIsLoading(false);
    }
  }

  async function handleSendReset() {
    setResetLoading(true);
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (res.ok) {
        setResetSent(true);
      } else {
        setError("Erreur lors de l'envoi. Réessayez.");
      }
    } catch {
      setError("Erreur lors de l'envoi. Réessayez.");
    } finally {
      setResetLoading(false);
    }
  }

  // État : compte existant détecté
  if (accountExists) {
    if (resetSent) {
      return (
        <div className="text-center space-y-4">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-success-soft mx-auto">
            <Mail className="h-7 w-7 text-success" />
          </div>
          <div>
            <h2 className="text-lg font-bold">Email envoyé !</h2>
            <p className="text-sm text-muted-foreground mt-2">
              Un lien de réinitialisation a été envoyé à <strong className="text-foreground">{email}</strong>.
            </p>
            <p className="text-sm text-muted-foreground mt-1">
              Vérifiez votre boîte de réception et vos spams.
            </p>
          </div>
          <Button asChild className="w-full h-11 rounded-xl font-semibold text-sm mt-2">
            <Link href="/login">
              Se connecter
            </Link>
          </Button>
        </div>
      );
    }

    return (
      <div className="space-y-4">
        <div className="rounded-xl bg-warning-soft border border-warning-border p-4 text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-warning-border/40 mx-auto mb-3">
            <KeyRound className="h-5 w-5 text-warning" />
          </div>
          <p className="text-sm font-medium text-warning">
            Un compte existe déjà avec l&apos;adresse
          </p>
          <p className="text-sm font-semibold text-warning mt-1">{email}</p>
        </div>

        <p className="text-sm text-muted-foreground text-center">
          Mot de passe oublié ? Nous pouvons vous envoyer un lien pour en définir un nouveau.
        </p>

        <Button
          onClick={handleSendReset}
          className="w-full h-11 rounded-xl font-semibold text-sm"
          disabled={resetLoading}
        >
          {resetLoading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
              Envoi en cours...
            </>
          ) : (
            <>
              <Mail className="h-4 w-4 mr-2" />
              Recevoir un lien de réinitialisation
            </>
          )}
        </Button>

        <div className="flex gap-3">
          <Button asChild variant="outline" className="w-full h-11 rounded-xl text-sm flex-1">
            <Link href="/login">
              Se connecter
            </Link>
          </Button>
          <Button
            variant="ghost"
            className="flex-1 h-11 rounded-xl text-sm"
            onClick={() => {
              setAccountExists(false);
              setEmail("");
            }}
          >
            <ArrowLeft className="h-4 w-4 mr-1" />
            Autre email
          </Button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="mb-6 text-center">
        <h1 className="mb-3 text-xl font-bold text-[var(--color-brand-deep)]">Créer votre compte MyGestia</h1>
        <span className="inline-block bg-primary/10 text-primary text-xs font-semibold px-3 py-1 rounded-full">
          {planLabel}
        </span>
        <p className="text-xs text-muted-foreground mt-2">14 jours d&apos;essai gratuit · Sans carte bancaire</p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="rounded-xl bg-danger-soft border border-danger-border p-3 text-sm text-danger text-center">
            {error}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="firstName" className="text-sm font-medium">Prénom</Label>
            <Input
              id="firstName"
              type="text"
              placeholder="Jean"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              required
              disabled={isLoading}
              className="rounded-xl h-11"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="name" className="text-sm font-medium">Nom</Label>
            <Input
              id="name"
              type="text"
              placeholder="Dupont"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              disabled={isLoading}
              className="rounded-xl h-11"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="email" className="text-sm font-medium">Adresse email</Label>
          <Input
            id="email"
            type="email"
            placeholder="votre@email.fr"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="email"
            disabled={isLoading}
            className="rounded-xl h-11"
          />
        </div>

        <Button type="submit" className="w-full h-11 rounded-xl font-semibold text-sm mt-2" disabled={isLoading}>
          {isLoading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
              Création en cours...
            </>
          ) : (
            "Créer mon compte gratuitement"
          )}
        </Button>

        <p className="text-xs text-muted-foreground text-center leading-relaxed">
          En créant un compte, vous acceptez nos{" "}
          <Link href="/cgu" className="underline hover:text-foreground">CGU</Link> et notre{" "}
          <Link href="/politique-confidentialite" className="underline hover:text-foreground">Politique de confidentialité</Link>.
        </p>
      </form>

      <div className="mt-6 pt-4 border-t text-center">
        <p className="text-sm text-muted-foreground">
          Déjà un compte ?{" "}
          <Link href="/login" className="text-primary font-medium hover:underline">
            Se connecter
          </Link>
        </p>
      </div>
    </>
  );
}

export default function SignupPage() {
  return (
    <Suspense fallback={<div className="h-48 animate-pulse rounded-xl bg-muted" />}>
      <SignupForm />
    </Suspense>
  );
}

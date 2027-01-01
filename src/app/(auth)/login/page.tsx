"use client";

import { Suspense, useState } from "react";
import { signIn } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2 } from "lucide-react";
import { safeCallbackUrl } from "./safe-callback-url";

function LoginForm() {
  const searchParams = useSearchParams();
  const callbackUrl = safeCallbackUrl(searchParams.get("callbackUrl"));
  const reason = searchParams.get("reason");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const idleMessage = reason === "idle" ? "Vous avez été déconnecté pour inactivité." : null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setIsLoading(true);
    try {
      const result = await signIn("credentials", { email, password, redirect: false });
      if (!result?.ok || result.error) {
        setError("Email ou mot de passe incorrect");
      } else {
        // Une seule navigation complète laisse la sélection de société poser
        // son cookie avant le rendu du lien direct, y compris sous WebKit.
        window.location.assign(callbackUrl);
      }
    } catch {
      // La requête n'a pas pu partir (page ouverte avant une mise à jour, réseau coupé).
      setError("Connexion impossible pour le moment. Rechargez la page puis réessayez.");
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {callbackUrl === "/documents/drive" && (
        <p className="rounded-lg bg-muted p-3 text-sm">
          Connectez-vous à MyGestia pour ouvrir Mon Drive. Vous choisirez votre compte professionnel à l’étape suivante.
        </p>
      )}
      {idleMessage && (
        <div className="rounded-xl bg-warning-soft border border-warning-border p-3 text-sm text-warning text-center">
          {idleMessage}
        </div>
      )}
      {error && (
        <div className="rounded-xl bg-danger-soft border border-danger-border p-3 text-sm text-danger text-center">
          {error}
        </div>
      )}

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
          className="rounded-xl h-11 text-base md:text-sm"
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="password" className="text-sm font-medium">Mot de passe</Label>
        <Input
          id="password"
          type="password"
          placeholder="Votre mot de passe"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          autoComplete="current-password"
          disabled={isLoading}
          className="rounded-xl h-11 text-base md:text-sm"
        />
      </div>

      <div className="flex justify-end">
        {/* Une session 2FA partielle redirige les préchargements de ces deux
            pages vers des segments absents de la page de vérification. */}
        <Link prefetch={false} href="/forgot-password" className="text-xs text-muted-foreground hover:text-primary">
          Mot de passe oublié ?
        </Link>
      </div>

      <Button type="submit" className="w-full h-11 touch-manipulation rounded-xl font-semibold text-sm mt-2" disabled={isLoading}>
        {isLoading ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin mr-2" />
            Connexion...
          </>
        ) : (
          "Se connecter"
        )}
      </Button>

      <div className="mt-4 pt-4 border-t text-center">
        <p className="text-sm text-muted-foreground">
          Pas encore de compte ?{" "}
          <Link prefetch={false} href="/signup" className="text-primary font-medium hover:underline">
            Créer un compte
          </Link>
        </p>
      </div>
    </form>
  );
}

export default function LoginPage() {
  return (
    <>
      <h1 className="mb-6 text-center text-xl font-bold text-[var(--color-brand-deep)]">Connexion à MyGestia</h1>
      <Suspense fallback={<div className="h-48 animate-pulse rounded-xl bg-muted" />}>
        <LoginForm />
      </Suspense>
    </>
  );
}

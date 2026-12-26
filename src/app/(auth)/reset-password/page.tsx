"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, CheckCircle2 } from "lucide-react";

function ResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const legacyToken = searchParams.get("token");
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    // Attendre la fin de l’hydratation avant de consommer le fragment une seule fois.
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      const value = new URLSearchParams(window.location.hash.slice(1)).get("token") || legacyToken;
      setToken(previous => value || previous || "");
      if (value) window.history.replaceState(window.history.state, "", window.location.pathname);
    });
    return () => { active = false; };
  }, [legacyToken]);

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (password.length < 12) {
      setError("Le mot de passe doit contenir au moins 12 caractères");
      return;
    }

    if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
      setError("Le mot de passe doit contenir une majuscule, une minuscule, un chiffre et un caractere special");
      return;
    }

    if (password !== confirmPassword) {
      setError("Les mots de passe ne correspondent pas");
      return;
    }

    setIsLoading(true);

    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });

      if (res.ok) {
        setSuccess(true);
        setTimeout(() => router.push("/login"), 3000);
      } else {
        const data = await res.json();
        setError(data.error ?? "Une erreur est survenue");
      }
    } catch {
      setError("Une erreur est survenue");
    } finally {
      setIsLoading(false);
    }
  }

  if (token === null) return null;
  if (!token) {
    return (
      <div className="text-center space-y-4">
        <p className="text-sm text-danger">Lien de réinitialisation invalide.</p>
        <Link href="/forgot-password" className="text-sm text-primary hover:underline">
          Demander un nouveau lien
        </Link>
      </div>
    );
  }

  if (success) {
    return (
      <div className="text-center space-y-4">
        <div className="flex justify-center">
          <CheckCircle2 className="h-12 w-12 text-success" />
        </div>
        <h2 className="text-lg font-semibold">Mot de passe réinitialisé</h2>
        <p className="text-sm text-muted-foreground">
          Votre mot de passe a ete modifie avec succes. Vous allez etre redirige vers la page de connexion.
        </p>
        <Link href="/login" className="text-sm text-primary hover:underline inline-block">
          Se connecter
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-center">Nouveau mot de passe</h2>
        <p className="text-sm text-muted-foreground text-center mt-1">
          Choisissez un nouveau mot de passe securise.
        </p>
      </div>

      {error && (
        <div className="rounded-xl bg-danger-soft border border-danger-border p-3 text-sm text-danger text-center">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="password" className="text-sm font-medium">Nouveau mot de passe</Label>
          <Input
            id="password"
            type="password"
            placeholder="Minimum 12 caractères"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={12}
            autoComplete="new-password"
            disabled={isLoading}
            className="rounded-xl h-11"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="confirmPassword" className="text-sm font-medium">Confirmer le mot de passe</Label>
          <Input
            id="confirmPassword"
            type="password"
            placeholder="Retapez le mot de passe"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            required
            minLength={12}
            autoComplete="new-password"
            disabled={isLoading}
            className="rounded-xl h-11"
          />
        </div>

        <Button type="submit" className="w-full h-11 rounded-xl font-semibold text-sm" disabled={isLoading}>
          {isLoading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
              Réinitialisation...
            </>
          ) : (
            "Réinitialiser le mot de passe"
          )}
        </Button>
      </form>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="h-48 animate-pulse rounded-xl bg-muted" />}>
      <ResetPasswordForm />
    </Suspense>
  );
}

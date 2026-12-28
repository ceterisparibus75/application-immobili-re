"use client";

import { navigateAfterSecondFactor } from "../safe-callback-url";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Loader2, ShieldCheck } from "lucide-react";
import { completeTwoFactorLogin } from "@/actions/auth";
import { LogoMyGestia } from "@/components/layout/logo-mygestia";

export default function TwoFactorForm({ exhausted }: { exhausted: boolean }) {
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);

  const valid = recovery
    ? /^[a-f0-9]{5}-[a-f0-9]{5}$/i.test(code.trim())
    : /^\d{6}$/.test(code.replace(/\s/g, ""));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || isLoading) return;
    setError("");
    setIsLoading(true);

    try {
      const result = await completeTwoFactorLogin(code);
      if (result.success) {
        navigateAfterSecondFactor(result.data?.redirectTo);
      } else {
        setError(result.error ?? "Code invalide");
      }
    } catch {
      setError("Une erreur est survenue");
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <>
      <div className="lg:hidden flex items-center justify-center gap-2 mb-8">
        <LogoMyGestia className="h-9" width={140} height={36} />
      </div>
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-primary" />
            <CardTitle className="text-2xl">Vérification en deux étapes</CardTitle>
          </div>
          <CardDescription>
            {recovery
              ? "Saisissez un code de secours à usage unique, avec le tiret entre les deux groupes de cinq caractères."
              : "Entrez le code à 6 chiffres de votre application d’authentification."}
          </CardDescription>
        </CardHeader>
        <form onSubmit={handleSubmit}>
          <CardContent className="space-y-4">
            {error && (
              <div role="alert" className="rounded-md bg-danger-soft border border-danger-border p-3 text-sm text-danger">
                {error}
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="code">{recovery ? "Code de secours" : "Code d’authentification"}</Label>
              <Input
                id="code"
                type={recovery ? "password" : "text"}
                inputMode={recovery ? "text" : "numeric"}
                pattern={recovery ? undefined : "[0-9 ]*"}
                maxLength={recovery ? 11 : 7}
                placeholder={recovery ? "XXXXX-XXXXX" : "000 000"}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
                autoComplete="one-time-code"
                disabled={isLoading}
                className="text-center text-2xl tracking-widest font-mono"
              />
            </div>
          </CardContent>
          <CardFooter className="flex flex-col gap-2">
            <Button
              type="submit"
              className="w-full"
              disabled={isLoading || !valid}
            >
              {isLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Verification...
                </>
              ) : (
                "Vérifier"
              )}
            </Button>
            {exhausted ? (
              <p role="status" className="text-sm text-muted-foreground">
                Vos codes de secours sont épuisés. Utilisez votre application d’authentification.
              </p>
            ) : (
              <Button
                type="button"
                variant="link"
                disabled={isLoading}
                onClick={() => {
                  setCode("");
                  setError("");
                  setRecovery(!recovery);
                }}
              >
                {recovery ? "Utiliser l’application" : "Utiliser un code de secours"}
              </Button>
            )}
          </CardFooter>
        </form>
      </Card>
    </>
  );
}

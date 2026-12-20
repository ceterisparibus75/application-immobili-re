"use client";
import type { ConfirmOptions } from "@/components/ui/confirm-dialog";

export async function adminPassword(role: string, askPassword: (opts: ConfirmOptions) => Promise<boolean>) {
  if (role !== "ADMIN_SOCIETE" && role !== "SUPER_ADMIN") return undefined;
  let password = "";
  const ok = await askPassword({
    title: "Confirmer la nomination d’un administrateur",
    description: <label>Votre mot de passe actuel
      <input type="password" autoComplete="current-password" className="mt-2 w-full rounded-md border p-2"
        onChange={event => { password = event.target.value; }} />
    </label>,
  });
  return ok ? password : null;
}

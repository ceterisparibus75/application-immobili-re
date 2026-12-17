/**
 * Avertissement de fin de période à accepter (décision « Additionner, prévenir » du
 * 17/12/2026) : pendant la coexistence de deux contrats, une action qui dépasse la
 * formule de l'état final renvoie `confirmationRequired`. Côté écran, ce module affiche
 * l'avertissement puis relance l'action avec l'accord. Si l'utilisateur renonce, le
 * premier résultat (échec portant l'avertissement) est rendu : l'écran l'affiche comme
 * une erreur ordinaire, rien n'a été créé.
 * Sans "use server" : simple fonction partagée par les écrans.
 */
import type { ConfirmOptions } from "@/components/ui/confirm-dialog";

type Confirm = (options: ConfirmOptions) => Promise<boolean>;

const windowConfirm: Confirm = async (options) =>
  typeof window === "undefined"
    ? false
    : window.confirm(`${options.title}\n\n${typeof options.description === "string" ? options.description : ""}`);

/** Lance `run(false)` ; si le serveur demande un accord, l'affiche et relance `run(true)`. */
export async function withEndOfPeriodConfirmation<R extends { confirmationRequired?: string }>(
  run: (acceptEndOfPeriodWarning: boolean) => Promise<R>,
  confirm: Confirm = windowConfirm
): Promise<R> {
  const first = await run(false);
  if (!first?.confirmationRequired) return first;
  const ok = await confirm({
    title: "Au-delà de votre formule après la fin de période",
    description: first.confirmationRequired,
    confirmLabel: "Continuer quand même",
  });
  return ok ? run(true) : first;
}

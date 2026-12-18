/**
 * Avertissement de fin de période à accepter (décision « Additionner, prévenir » du
 * 17/12/2026) : pendant la coexistence de deux contrats, une action qui dépasse la
 * formule de l'état final renvoie `confirmationRequired`. Côté écran, ce module affiche
 * l'avertissement dans la boîte de dialogue de l'application (`useConfirm`, passée par
 * l'écran — jamais `window.confirm`, relecture R17) puis relance l'action avec l'accord.
 * Si l'utilisateur renonce, le premier résultat (échec portant l'avertissement) est
 * rendu : l'écran l'affiche comme une erreur ordinaire, rien n'a été créé.
 * Série de créations (immeuble et ses lots lus par l'IA, par exemple) :
 * `endOfPeriodConfirmationSeries` ne pose la question qu'une fois pour toute la série,
 * avec le nombre de créations restantes et l'effet d'un refus.
 * Sans "use server" : simple fonction partagée par les écrans.
 */
import type { ConfirmOptions } from "@/components/ui/confirm-dialog";

/** Fonction renvoyée par `useConfirm()`. */
export type Confirm = (options: ConfirmOptions) => Promise<boolean>;

type Run<R> = (acceptEndOfPeriodWarning: boolean) => Promise<R>;

const TITLE = "Avertissement sur la fin de période";
/** Texte ajouté à la question d'une série : ce qu'ajoute la série et ce que fait un refus. */
function seriesNote(remaining: number | undefined): string {
  if (!remaining || remaining < 1) return " Votre réponse vaut pour les créations suivantes de cette série ; ce qui est déjà créé est conservé.";
  const lots = remaining > 1 ? `${remaining} lots` : "1 lot";
  return ` Cette série ajoute encore ${lots} ; les lots déjà créés sont conservés. Si vous refusez, ${remaining > 1 ? `ces ${lots} ne sont pas créés` : "ce lot n'est pas créé"}.`;
}

/**
 * Série d'actions soumises à un seul accord : la première action qui demande l'accord
 * affiche l'avertissement, avec le nombre de créations restantes (`remaining`, relecture
 * R19) ; la réponse vaut pour les suivantes (accord : relancées directement avec
 * l'accord ; refus : `refused()` devient vrai, l'écran arrête la série et l'annonce).
 */
export function endOfPeriodConfirmationSeries(confirm: Confirm) {
  let decision: boolean | null = null;
  async function run<R extends { confirmationRequired?: string }>(action: Run<R>, remaining?: number): Promise<R> {
    if (decision === true) return action(true);
    const first = await action(false);
    if (!first?.confirmationRequired || decision === false) return first;
    decision = await confirm({
      title: TITLE,
      description: `${first.confirmationRequired}${seriesNote(remaining)}`,
      confirmLabel: "Continuer quand même",
    });
    return decision ? action(true) : first;
  }
  return { run, refused: () => decision === false };
}

/** Action isolée : `run(false)` ; si le serveur demande un accord, l'affiche et relance `run(true)`. */
export async function withEndOfPeriodConfirmation<R extends { confirmationRequired?: string }>(
  run: Run<R>,
  confirm: Confirm
): Promise<R> {
  const first = await run(false);
  if (!first?.confirmationRequired) return first;
  const ok = await confirm({
    title: TITLE,
    description: first.confirmationRequired,
    confirmLabel: "Continuer quand même",
  });
  return ok ? run(true) : first;
}

/**
 * Valeur du mot de passe envoyée par le formulaire « Modifier » d'une dataroom
 * (relecture du 20/12/2026). `updateDataroom` traite `undefined` comme « inchangé »,
 * et `null` ou une chaîne vide comme « retirer le mot de passe ». Un champ laissé
 * vide doit donc envoyer `undefined` : envoyer `null` effaçait le mot de passe à
 * chaque enregistrement et ouvrait le lien public sans protection.
 */
export function dataroomPasswordUpdate(typed: string, removePassword: boolean): string | undefined {
  if (removePassword) return "";
  return typed ? typed : undefined;
}

export const consent =
  "J’ai lu cet accord et je le signe électroniquement en mon nom à l’aide du code reçu par courriel.";
export function agreementText(society: string, room: string) {
  return [
    "Accord de confidentialité · version 1",
    "Société : " + society,
    "Dataroom : " + room,
    "Je confirme accéder à cette dataroom à titre confidentiel et m’engage à ne pas diffuser les documents sans autorisation.",
    consent,
  ].join("\n\n");
}

export type Receipt = {
  id: string;
  email: string;
  signer: string;
  agreement: string;
  signedAt: Date | string;
  seal: string;
  dataroomId: string;
  invitationId: string | null;
};
export function receiptText(r: Receipt) {
  return [
    r.agreement,
    "Signature électronique simple par code envoyé à l’adresse indiquée.",
    "Signataire : " + r.signer,
    "Adresse vérifiée : " + r.email,
    "Date UTC : " + new Date(r.signedAt).toISOString(),
    "Référence : " + r.id,
    "Dossier : " + r.dataroomId,
    "Invitation : " + (r.invitationId ?? "Lien général"),
    "Sceau serveur HMAC-SHA256 : " + r.seal,
  ].join("\n");
}
export function downloadReceipt(r: Receipt) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([receiptText(r)], { type: "text/plain;charset=utf-8" }));
  link.download = "accord-confidentialite-" + r.id + ".txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

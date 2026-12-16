/**
 * Documents transmis par le locataire depuis son portail (A217, 17/12/2026).
 *
 * Chaque dépôt crée une fiche `Document` de la GED, catégorie
 * « Transmis par le locataire », rattachée au locataire (et à son bail en cours
 * s'il est unique). Le fichier est rangé sous `portal/<societyId>/<tenantId>/…`,
 * préfixe déjà reconnu par `/api/storage/view` et `society-storage.ts`.
 */

/** Catégorie GED des documents déposés par le locataire (`src/lib/document-categories.ts`). */
export const PORTAL_DOCUMENT_CATEGORY = "transmis_locataire";

/** Chemin de stockage d'un dépôt : `portal/<societyId>/<tenantId>/<horodatage>-<nom nettoyé>`. */
export function portalUploadStoragePath(societyId: string, tenantId: string, fileName: string, now = Date.now()): string {
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  return `portal/${societyId}/${tenantId}/${now}-${safeName}`;
}

/** Lien de la notification : GED filtrée sur le locataire, document ouvert (clé de déduplication unique). */
export function portalDocumentNotificationLink(tenantId: string, documentId: string): string {
  return `/documents?tenantId=${encodeURIComponent(tenantId)}&documentId=${encodeURIComponent(documentId)}`;
}

import { relativeName } from "./folder-import";
export type ParsedCharge = {
  description?: string | null;
  amount?: number | null;
  date?: string | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  supplierName?: string | null;
  categoryHint?: string | null;
  buildingAddress?:string|null;
  lotNumbers?:string[];
  invoiceNumber?: string | null;
  lines?: { description?: string; amount?: number; categoryHint?: string; kind?: string; periodStart?: string | null; periodEnd?: string | null }[];
  error?: string;
};

export async function analyzeChargePdf(file: File): Promise<ParsedCharge> {
  let storagePath: string;

  if (file.size > 4 * 1024 * 1024) {
    // Grands fichiers : upload direct vers Supabase
    const uploadUrlRes = await fetch("/api/storage/signed-upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, fileSize: file.size, mimeType: file.type }),
    });
    if (!uploadUrlRes.ok) {
      const { error: e } = await uploadUrlRes.json() as { error?: string };
      throw new Error(e ?? "Impossible de créer l'URL d'upload");
    }
    const { signedUrl, storagePath: sp } = await uploadUrlRes.json() as { signedUrl: string; storagePath: string };
    storagePath = sp;

    const uploaded = await fetch(signedUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/pdf" },
      body: file,
    });

    if (!uploaded.ok) throw new Error("Échec du transfert du PDF");
    const analyzeRes = await fetch("/api/charges/analyze-pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ storagePath }),
    });
    const json = await analyzeRes.json() as { data?: ParsedCharge; error?: string };
    if (!analyzeRes.ok || json.error) throw new Error(json.error ?? "Erreur d'analyse");
    return json.data!;
  } else {
    // Petits fichiers : envoi direct
    const formData = new FormData();
    formData.append("file", file);
    const analyzeRes = await fetch("/api/charges/analyze-pdf", {
      method: "POST",
      body: formData,
    });
    const json = await analyzeRes.json() as { data?: ParsedCharge; error?: string };
    if (!analyzeRes.ok || json.error) throw new Error(json.error ?? "Erreur d'analyse");
    return json.data!;
  }
}

// Le fichier de lecture IA est temporaire et indépendant de l'original validé.
export async function stageChargeOriginal(file: File) {
  if (file.type !== "application/pdf" || !file.size || file.size > 20 * 1024 * 1024) {
    throw Error("Sélectionnez un PDF de 20 Mo maximum.");
  }
  const response = await fetch("/api/storage/signed-upload", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: "charge-" + crypto.randomUUID() + ".pdf", fileSize: file.size, mimeType: file.type }),
  });
  if (!response.ok) throw Error("Impossible de préparer le dépôt GED.");
  const { storagePath, signedUrl } = await response.json();
  const upload = await fetch(signedUrl, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
  if (!upload.ok) throw Error("Transfert du PDF impossible. Réessayez.");
  return { fileName: file.name, relativePath: relativeName(file), storagePath: String(storagePath) };
}

export async function chargeFingerprint(file: File) {
  const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

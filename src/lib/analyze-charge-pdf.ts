export type ParsedCharge = {
  description?: string | null;
  amount?: number | null;
  date?: string | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  supplierName?: string | null;
  categoryHint?: string | null;
  invoiceNumber?: string | null;
  lines?: { description?: string; amount?: number; categoryHint?: string }[];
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

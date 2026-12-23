import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { createClient } from "@supabase/supabase-js";
import Anthropic from "@anthropic-ai/sdk";
import { env } from "@/lib/env";
import { routeRetryOptions, withRetry } from "@/lib/retryable";
import { isAllowedTemporaryPath } from "@/lib/storage-paths";
import { aiQuotaResponse } from "@/lib/ai-quota";

export const maxDuration = 120;

const EXTRACTION_PROMPT = `Tu es un expert en droit immobilier français. Analyse ce bail et extrais les informations structurées.

Réponds UNIQUEMENT avec un objet JSON valide (pas de markdown, pas d'explication).

Structure exacte :
{
  "immeuble": {
    "name": "Nom ou adresse courte de l'immeuble",
    "addressLine1": "Numéro et rue",
    "city": "Ville",
    "postalCode": "Code postal 5 chiffres",
    "buildingType": "BUREAU|COMMERCE|MIXTE|ENTREPOT"
  },
  "lot": {
    "number": "Numéro ou référence du lot (ex: A1, 12, RDC-G)",
    "lotType": "LOCAL_COMMERCIAL|BUREAUX|LOCAL_ACTIVITE|APPARTEMENT|ENTREPOT|PARKING|CAVE|TERRASSE|RESERVE",
    "area": 0.0,
    "floor": "RDC|1er|2ème...",
    "position": "Description de la position (ex: aile gauche, bâtiment B)"
  },
  "locataire": {
    "entityType": "PERSONNE_MORALE|PERSONNE_PHYSIQUE",
    "companyName": "Raison sociale si personne morale, sinon null",
    "companyLegalForm": "SAS|SARL|SA|EURL|SNC|EI|AUTRE ou null",
    "siret": "14 chiffres ou null",
    "legalRepName": "Nom prénom du représentant légal ou null",
    "legalRepTitle": "Gérant|Président|DG... ou null",
    "legalRepEmail": "Email représentant ou null",
    "legalRepPhone": "Téléphone représentant ou null",
    "firstName": "Prénom si personne physique, sinon null",
    "lastName": "Nom si personne physique, sinon null",
    "email": "Email principal (si absent utilise 'a-renseigner@exemple.fr')",
    "phone": "Téléphone ou null",
    "mobile": "Mobile ou null"
  },
  "bail": {
    "leaseType": "HABITATION|MEUBLE|ETUDIANT|MOBILITE|COLOCATION|SAISONNIER|LOGEMENT_FONCTION|ANAH|CIVIL|GLISSANT|SOUS_LOCATION|COMMERCIAL_369|DEROGATOIRE|PRECAIRE|BAIL_PROFESSIONNEL|MIXTE|EMPHYTEOTIQUE|CONSTRUCTION|REHABILITATION|BRS|RURAL",
    "startDate": "YYYY-MM-DD",
    "durationMonths": 108,
    "baseRentHT": 0.0,
    "depositAmount": 0.0,
    "paymentFrequency": "MENSUEL|TRIMESTRIEL",
    "vatApplicable": true,
    "vatRate": 20.0,
    "indexType": "IRL|ILC|ILAT|ICC|null",
    "baseIndexValue": 0.0,
    "baseIndexQuarter": "T1 2021|T2 2021|T3 2021|T4 2021|null",
    "revisionFrequency": 12,
    "rentFreeMonths": 0,
    "entryFee": 0.0,
    "destination": "HABITATION|BUREAU|COMMERCE|ACTIVITE|ENTREPOT|INDUSTRIEL|PROFESSIONNEL|MIXTE|PARKING|TERRAIN|AGRICOLE|HOTELLERIE|EQUIPEMENT|AUTRE|null",
    "tenantWorksClauses": "Clauses travaux preneur ou null"
  }
}

Règles :
- destination : usage prévu des locaux tel que mentionné dans le bail. HABITATION pour logement, BUREAU pour bureaux/tertiaire, COMMERCE pour boutique/restaurant, ACTIVITE pour atelier/artisanat, ENTREPOT pour stockage/logistique, INDUSTRIEL pour usine, PROFESSIONNEL pour cabinet libéral, MIXTE pour habitation+professionnel, PARKING pour garage/box, TERRAIN pour terrain nu, AGRICOLE pour exploitation agricole, HOTELLERIE pour hôtel/tourisme, EQUIPEMENT pour salle/crèche/clinique, AUTRE sinon. Si non précisé, déduire du type de bail.
- buildingType : COMMERCE pour local commercial/boutique, BUREAU pour bureaux, ENTREPOT pour entrepôt/stockage, MIXTE sinon
- leaseType : HABITATION pour bail vide loi 1989, MEUBLE pour bail meublé ALUR, ETUDIANT pour bail étudiant meublé 9 mois, MOBILITE pour bail mobilité ELAN, COLOCATION pour bail colocation, SAISONNIER pour location saisonnière, LOGEMENT_FONCTION pour logement de fonction, ANAH pour convention ANAH, CIVIL pour bail Code civil (résidence secondaire), GLISSANT pour bail glissant (insertion sociale), SOUS_LOCATION pour sous-location, COMMERCIAL_369 pour bail 3-6-9 (art. L145), DEROGATOIRE pour bail < 3 ans, PRECAIRE pour convention précaire, BAIL_PROFESSIONNEL pour bail professionnel (professions libérales), MIXTE pour bail mixte habitation+professionnel, EMPHYTEOTIQUE pour bail emphytéotique (18-99 ans), CONSTRUCTION pour bail à construction, REHABILITATION pour bail à réhabilitation, BRS pour bail réel solidaire (OFS), RURAL pour bail rural/agricole
- durationMonths : 36 pour habitation (3 ans), 12 pour meublé (1 an), 9 pour étudiant, 10 pour mobilité, 108 pour bail 3-6-9 (9 ans), 72 pour professionnel (6 ans), 36 pour dérogatoire (3 ans max), 1188 pour emphytéotique (99 ans)
- indexType : IRL pour habitation/meublé, ILC pour commercial/rural, ILAT pour professionnel/tertiaire, ICC rarement utilisé. Cherche la mention explicite dans le bail (ex: "indice de référence des loyers" = IRL, "indice des loyers commerciaux" = ILC)
- baseIndexValue : valeur numérique de l'indice de référence mentionnée dans le bail (ex: "indice de base 130.69", "IRL du T1 2021 = 130.69"). Si non trouvée, null
- baseIndexQuarter : trimestre de référence au format "T1 YYYY" (ex: "T1 2021", "T4 2020"). Cherche "trimestre de référence", "indice du T...", "publié au..."
- revisionFrequency : 12 par défaut (annuel). Si le bail mentionne une révision triennale, mettre 36
- Les montants sont en euros HT/an si loyer annuel, /mois si mensuel — converti toujours en euros HT/MOIS
- Si une info est absente, mets null pour les champs optionnels
- startDate au format ISO YYYY-MM-DD`;

function getSupabase() {
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return null;
  }
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
}

// Flux : le client upload le PDF directement vers Supabase (via signed URL),
// puis envoie le storagePath ici. Le serveur télécharge depuis Supabase
// et envoie à Claude pour extraction. Cela contourne la limite Vercel de 4.5 Mo.

export async function POST(req: NextRequest) {
  try {
    const context = await requireActiveSocietyRouteContext({ access: { module: "documents", permission: "write" }, minRole: "GESTIONNAIRE" });
    if (context instanceof NextResponse) return context;

    if (!env.ANTHROPIC_API_KEY) {
      return NextResponse.json(
        { error: "La clé API Anthropic n'est pas configurée. Contactez l'administrateur." },
        { status: 503 }
      );
    }

    const { storagePath } = (await req.json()) as { storagePath: string };
    if (!storagePath) {
      return NextResponse.json({ error: "storagePath manquant" }, { status: 400 });
    }

    // Vérifier que le chemin appartient à cette société
    if (!isAllowedTemporaryPath(storagePath, context)) {
      return NextResponse.json({ error: "Accès non autorisé au fichier" }, { status: 403 });
    }

    // Télécharger le PDF depuis Supabase
    const supabase = getSupabase();
    if (!supabase) {
      return NextResponse.json({ error: "Stockage non configuré" }, { status: 503 });
    }
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
    const { data: fileData, error: dlError } = await supabase.storage
      .from(bucket)
      .download(storagePath);

    if (dlError || !fileData) {
      console.error("[import/analyze] download error", dlError);
      return NextResponse.json({ error: "Impossible de récupérer le fichier" }, { status: 500 });
    }

    const fileBuffer = Buffer.from(await fileData.arrayBuffer());
    const pdfBase64 = fileBuffer.toString("base64");

    // Analyse via Claude
    const anthropic = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 0 /* essais : withRetry */ });

    const aiQuota = await aiQuotaResponse(context.societyId);
    if (aiQuota) return aiQuota;
    const message = await withRetry(() => anthropic.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 4096,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "document",
              source: { type: "base64", media_type: "application/pdf", data: pdfBase64 },
            } as Anthropic.DocumentBlockParam,
            { type: "text", text: EXTRACTION_PROMPT },
          ],
        },
      ],
    }), routeRetryOptions(maxDuration));

    const rawText = message.content[0].type === "text" ? message.content[0].text : "";

    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return NextResponse.json(
        { error: "Impossible d'extraire les données du document. Vérifiez qu'il s'agit bien d'un bail." },
        { status: 422 }
      );
    }

    // Nettoyage du fichier temporaire
    void supabase.storage.from(bucket).remove([storagePath]).catch(() => null);

    const extracted = JSON.parse(jsonMatch[0]);
    return NextResponse.json(extracted);
  } catch (error) {
    console.error("[import/analyze]", error);
    const msg = error instanceof Error ? error.message : "Erreur lors de l'analyse du document";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

import { z } from "zod";
import { payerSchema, postalTaxReady, postalVat } from "./postal/vat";

export type Declaration = { payer: string; siret: string };
type Identity = { legalForm: string; siret: string | null; postalCode: string; country: string; vatNumber: string | null };
const declaration = z.object({ payer: payerSchema, siret: z.string().max(30) }).strict();
const establishment = z.object({ siret: z.string(), code_postal: z.string(), etat_administratif: z.literal("A") });
const normalize = (s?: string | null) => s?.replace(/\s/g, "") || "";

export async function subscriptionFiscalProfile(identity: Identity | null, input: unknown) {
  const parsed = declaration.safeParse(input);
  if (!parsed.success || !identity) return { error: "Déclarez le profil fiscal du payeur avant de souscrire." } as const;
  const { payer } = parsed.data;
  const pro = payer.startsWith("PRO_");
  const re = payer.endsWith("_RE");
  const zip = identity.postalCode.trim();
  const country = identity.country.trim().toUpperCase();
  if (!(re ? ["FR","FRANCE","RE","LA RÉUNION","RÉUNION"].includes(country) && /^974\d{2}$/.test(zip)
    : ["FR","FRANCE"].includes(country) && /^(?:0[1-9]|[1-8]\d|9[0-5])\d{3}$/.test(zip)))
    return { error: "Le territoire déclaré doit correspondre à l’adresse de la fiche du payeur (métropole ou La Réunion)." } as const;
  if (!pro && normalize(identity.vatNumber))
    return { error: "Un numéro de TVA figure sur la fiche. Faites vérifier le statut fiscal par le support." } as const;
  const siret = normalize(parsed.data.siret);
  if (pro || identity.legalForm !== "PERSONNE_PHYSIQUE" || identity.siret || siret) {
    if (!/^\d{14}$/.test(siret) || siret !== normalize(identity.siret))
      return { error: "Saisissez les 14 chiffres du SIRET enregistré sur la fiche de la société." } as const;
    try {
      const response = await fetch("https://recherche-entreprises.api.gouv.fr/search?q=" + siret + "&per_page=1", {
        signal: AbortSignal.timeout(6000), redirect: "error", cache: "no-store",
      });
      if (!response.ok) throw Error();
      const company = (await response.json()).results?.[0];
      if (company?.etat_administratif !== "A" || ![company.siege, ...(company.matching_etablissements ?? [])].some(item => {
        const match = establishment.safeParse(item);
        return match.success && match.data.siret === siret && match.data.code_postal === zip;
      })) return { error: "Établissement actif introuvable pour ce SIRET et ce code postal. Vérifiez la fiche ou contactez le support." } as const;
    } catch {
      return { error: "Le registre des entreprises est indisponible. Réessayez avant de souscrire." } as const;
    }
  }
  try {
    if (!postalTaxReady()) throw Error();
    const vat = postalVat(payer, 10000);
    return { fiscal: { payer, siret, zip, rate: vat.rate, percent: vat.basisPoints / 100 } } as const;
  } catch {
    return { error: "Configuration de TVA indisponible. Paiement suspendu." } as const;
  }
}
export type SubscriptionFiscal = NonNullable<Awaited<ReturnType<typeof subscriptionFiscalProfile>>["fiscal"]>;

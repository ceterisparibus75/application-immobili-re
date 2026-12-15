/**
 * /llms.txt et /llms-full.txt (format https://llmstxt.org) : présentation factuelle du site
 * pour les robots d'IA, générée à partir des données existantes (offres, pages de
 * référencement, articles du blog, questions fréquentes) pour ne jamais diverger du site.
 *
 * Règle de contenu : uniquement des fonctions réellement présentes dans l'application,
 * aucune allégation non vérifiable, aucun chiffre de clients.
 */
import { articles } from "@/app/blog/_data/articles";
import { faqs, plans, pricingFaqs, type Plan } from "@/components/landing/data";
import { A_PROPOS, A_PROPOS_PATH } from "@/lib/a-propos";
import { PUBLIC_SITE_URL, PUBLISHER, PUBLISHER_LEGAL_IDENTITY, SITE_NAME } from "@/lib/seo";
import { SEO_LANDINGS, SEO_LANDING_SLUGS } from "@/lib/seo-landings";

const url = (path: string) => `${PUBLIC_SITE_URL}${path}`;

const SUMMARY =
  `${SITE_NAME} est un logiciel de gestion immobilière et locative en ligne (SaaS, en français) pour les SCI, ` +
  "holdings patrimoniales, foncières privées et family offices qui gèrent un patrimoine réparti entre plusieurs sociétés. " +
  `Il est édité par ${PUBLISHER.legalName}, ${PUBLISHER.streetAddress}, ${PUBLISHER.postalCode} ${PUBLISHER.locality} (${PUBLISHER.region}, France).`;

/** Fonctions présentes dans l'application (vérifiées dans le code au 15/12/2026). */
const FONCTIONS = [
  "Multi-sociétés : chaque société (SCI, SARL, SAS, holding) a son patrimoine, ses baux, ses comptes bancaires et sa comptabilité, avec une vue consolidée au niveau du propriétaire.",
  "Baux d'habitation (nus et meublés), commerciaux, professionnels et de parkings ; locataires, garants et candidatures.",
  "Appels de loyers et quittances PDF générés automatiquement.",
  "Révision des loyers sur les indices INSEE (IRL, ILC, ILAT), synchronisés depuis l'INSEE, à la date anniversaire du bail.",
  "Charges : provisions, clés de répartition, charges récupérables et régularisation annuelle des charges.",
  "Connexion bancaire et rapprochement des paiements avec les loyers appelés.",
  "Relances des impayés à trois niveaux, avec historique par locataire.",
  "Comptabilité immobilière : écritures, plan comptable immobilier et export du fichier des écritures comptables (FEC).",
  "Démembrement de propriété (usufruit et nue-propriété) et récapitulatif fiscal par lot pour la déclaration des revenus fonciers (formulaire 2044).",
  "Facture électronique : transmission des factures via une plateforme agréée et e-reporting (intégration en cours de validation en conditions réelles).",
  "Portail locataire sécurisé, gestion documentaire et reporting propriétaire consolidé.",
  "Sécurité : coordonnées bancaires chiffrées (AES-256-GCM), double authentification, journal d'audit, données hébergées dans l'Union européenne.",
];

function planLine(p: Plan): string {
  return `${p.name} : ${p.price} € HT par mois ou ${p.priceYearly} € HT par an — ${p.description} (${p.limits}).`;
}

function linkLine(title: string, path: string, description?: string): string {
  return `- [${title}](${url(path)})${description ? `: ${description}` : ""}`;
}

function sections(): string[] {
  return [
    "## Fonctions",
    "",
    ...FONCTIONS.map((f) => `- ${f}`),
    "",
    "## Offres et tarifs",
    "",
    ...plans.map((p) => `- ${planLine(p)}`),
    "- Essai gratuit de 14 jours, sans carte bancaire.",
    "",
    "## Pages principales",
    "",
    linkLine("Accueil", "/", "présentation du logiciel de gestion immobilière et locative multi-sociétés"),
    linkLine("Tarifs", "/pricing", "offres Starter, Pro et Enterprise, prix HT et questions fréquentes"),
    ...SEO_LANDING_SLUGS.map((slug) => linkLine(SEO_LANDINGS[slug].label, `/${slug}`, SEO_LANDINGS[slug].metaDescription)),
    linkLine("Sécurité et conformité", "/securite", "chiffrement, authentification, journal d'audit, RGPD et hébergement"),
    "",
    "## Blog",
    "",
    ...articles.map((a) => linkLine(a.title, `/blog/${a.slug}`, a.description)),
    "",
    "## Éditeur et contact",
    "",
    linkLine("À propos", A_PROPOS_PATH, `origine de ${SITE_NAME} : une foncière familiale qui n'a pas trouvé les outils nécessaires et adaptés à la gestion de son patrimoine`),
    linkLine("Contact", "/contact", "demande de démonstration ou question commerciale"),
    linkLine(
      "Mentions légales",
      "/mentions-legales",
      `éditeur ${PUBLISHER_LEGAL_IDENTITY}, ${PUBLISHER.streetAddress}, ${PUBLISHER.postalCode} ${PUBLISHER.locality}, ${PUBLISHER.region} ; directeur de la publication ${PUBLISHER.publicationDirector} ; courriel ${PUBLISHER.email}`,
    ),
    `- [Chaîne YouTube de ${SITE_NAME}](https://www.youtube.com/@mygestia): chaîne officielle`,
    `- [Tra Giang Bui Duc sur LinkedIn](https://www.linkedin.com/in/tra-giang-bui-duc-085a35406/): profil du dirigeant de ${SITE_NAME}`,
    `- [Fiche Google de ${SITE_NAME}](https://www.google.com/maps/search/?api=1&query=Mygestia.immo): fiche Google Business « Mygestia.immo »`,
  ];
}

/** Contenu de /llms.txt. */
export function buildLlmsTxt(): string {
  return [
    `# ${SITE_NAME}`,
    "",
    `> ${SUMMARY}`,
    "",
    "Le logiciel s'utilise dans un navigateur, sans installation. Il vise les patrimoines de plusieurs lots et plusieurs sociétés ; pour un seul logement, un outil plus léger suffit souvent.",
    "",
    ...sections(),
    "",
    "## Optional",
    "",
    linkLine("Version complète de ce fichier", "/llms-full.txt", "mêmes informations et texte des pages principales"),
    linkLine("Conditions générales de vente", "/cgv"),
    linkLine("Politique de confidentialité", "/politique-confidentialite"),
    "",
  ].join("\n");
}

function faqBlock(title: string, list: readonly { q: string; a: string }[]): string[] {
  return [`### ${title}`, "", ...list.flatMap((f) => [`**${f.q}**`, "", f.a, ""])];
}

/** Contenu de /llms-full.txt : /llms.txt plus le texte des pages principales. */
export function buildLlmsFullTxt(): string {
  const pages = SEO_LANDING_SLUGS.flatMap((slug) => {
    const page = SEO_LANDINGS[slug];
    return [
      `### ${page.h1}`,
      "",
      `Source : ${url(`/${slug}`)}`,
      "",
      page.lead,
      "",
      ...page.sections.flatMap((s) => [
        `#### ${s.title}`,
        "",
        ...s.paragraphs.flatMap((p) => [p, ""]),
        ...(s.bullets?.length ? [...s.bullets.map((b) => `- ${b}`), ""] : []),
      ]),
      ...faqBlock(`Questions fréquentes — ${page.label}`, page.faqs),
    ];
  });

  return [
    buildLlmsTxt().trimEnd(),
    "",
    "## Contenu des pages",
    "",
    `### Tarifs`,
    "",
    `Source : ${url("/pricing")}`,
    "",
    ...plans.flatMap((p) => [`#### ${p.name}`, "", planLine(p), "", ...p.features.map((f) => `- ${f}`), ""]),
    ...faqBlock("Questions fréquentes — Tarifs", pricingFaqs),
    ...faqBlock("Questions fréquentes — Accueil", faqs),
    `### ${A_PROPOS.h1}`,
    "",
    `Source : ${url(A_PROPOS_PATH)}`,
    "",
    A_PROPOS.lead,
    "",
    ...A_PROPOS.sections.flatMap((s) => [`#### ${s.title}`, "", ...s.paragraphs.flatMap((p) => [p, ""])]),
    ...pages,
  ].join("\n");
}

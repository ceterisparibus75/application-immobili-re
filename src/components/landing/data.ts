import {
  Building2,
  BarChart3,
  FileText,
  Users,
  Shield,
  Banknote,
  BellRing,
  TrendingUp,
  Receipt,
  Bot,
  Building,
  CalendarRange,
  Workflow,
  UserSearch,
} from "lucide-react";
import type { ElementType } from "react";
import {
  PUBLIC_SITE_URL,
  faqPageJsonLd,
  organizationJsonLd,
  planOffersJsonLd,
} from "@/lib/seo";

/**
 * Présence en ligne officielle (pied de page du site, JSON-LD, llms.txt).
 * Google : fiche Google Business « Mygestia.immo » — remplacer l'URL de recherche
 * Maps par le lien « Partager le profil » dès qu'il est communiqué.
 * LinkedIn : profil du dirigeant tant que la page entreprise n'existe pas.
 */
export const SOCIAL_LINKS = {
  linkedin: { label: "LinkedIn", title: "Tra Giang Bui Duc, dirigeant de MyGestia, sur LinkedIn", url: "https://www.linkedin.com/in/tra-giang-bui-duc-085a35406/" },
  youtube: { label: "YouTube", title: "Chaîne YouTube de MyGestia", url: "https://www.youtube.com/@mygestia" },
  google: { label: "Google", title: "Fiche Google de MyGestia", url: "https://www.google.com/maps/search/?api=1&query=Mygestia.immo" },
} as const;

export const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME ?? "MyGestia";
/** URL canonique du site public (www), utilisée par les données structurées. */
export const SITE_URL = PUBLIC_SITE_URL;

/* ─── Types ─────────────────────────────────────────────────────────── */

/** Atout affiché sous la maquette de l'accueil (icône + libellé, pas un chiffre). */
export interface Asset {
  icon: ElementType;
  label: string;
}

export interface Feature {
  icon: ElementType;
  title: string;
  description: string;
}

export interface Highlight {
  icon: ElementType;
  title: string;
  description: string;
}

export interface Step {
  step: string;
  title: string;
  description: string;
}

/** Cas d'usage type : scénario illustratif, sans client ni chiffre présentés comme réels. */
export interface UseCase {
  title: string;
  profile: string;
  challenge: string;
  solution: string;
  outcome: string;
}

export interface Plan {
  name: string;
  description: string;
  price: number;
  priceYearly: number;
  limits: string;
  features: string[];
  highlighted: boolean;
}

export interface Faq {
  q: string;
  a: string;
}

/* ─── Data ──────────────────────────────────────────────────────────── */

export const assets: Asset[] = [
  { icon: Building2, label: "Conçu pour les portefeuilles de 20 à 300 lots" },
  { icon: Building, label: "Multi-sociétés : SCI, holdings et entités dédiées" },
  { icon: FileText, label: "Export FEC prêt pour l\u2019expert-comptable" },
  { icon: Banknote, label: "Rapprochement bancaire et trésorerie" },
];

export const features: Feature[] = [
  {
    icon: Building2,
    title: "Vision multi-entités",
    description:
      "Structurez chaque SCI, SARL ou entité dédiée sans perdre la vision propriétaire : actifs, loyers, dette, trésorerie et alertes consolidés.",
  },
  {
    icon: FileText,
    title: "Rigueur comptable",
    description:
      "Plan comptable immobilier, écritures validées, export FEC, pièces justificatives et rapprochement bancaire dans un même référentiel exploitable par l'expert-comptable.",
  },
  {
    icon: Users,
    title: "Relation locataire structurée",
    description:
      "Portail sécurisé pour les locataires, facturation automatisée, centralisation documentaire. Communication maîtrisée et traçable.",
  },
  {
    icon: Banknote,
    title: "Gestion locative complète",
    description:
      "Tous types de baux français, facturation automatique, révisions indicielles IRL/ILC/ILAT, relances et portail locataire pour la gestion courante.",
  },
  {
    icon: Building,
    title: "Charges et copropriété",
    description:
      "Suivi des charges récupérables, provisions, clés de répartition, appels et justificatifs pour fiabiliser les régularisations.",
  },
  {
    icon: CalendarRange,
    title: "Locations spécifiques",
    description:
      "Baux commerciaux, professionnels, habitation, parkings et usages particuliers : un modèle assez souple pour les portefeuilles mixtes.",
  },
  {
    icon: Bot,
    title: "Assistant IA intégré",
    description:
      "Chatbot conversationnel, génération automatique de courriers, prédiction des impayés et analyse documentaire assistée par intelligence artificielle.",
  },
  {
    icon: Workflow,
    title: "Automatisation opérationnelle",
    description:
      "Tâches planifiées, relances, alertes diagnostics, assurances, baux, rapports et révisions pour réduire les tâches récurrentes.",
  },
  {
    icon: UserSearch,
    title: "CRM & Candidatures",
    description:
      "Centralisez et qualifiez les candidatures locataires. Suivi du pipeline, scoring des dossiers et communication intégrée.",
  },
  {
    icon: BarChart3,
    title: "Reporting et KPI consolidés",
    description:
      "Tableaux de bord par entité et au niveau propriétaire : rendement, occupation, impayés, LTV, dette, trésorerie et échéances.",
  },
  {
    icon: Shield,
    title: "Environnement sécurisé et conforme",
    description:
      "Chiffrement AES-256-GCM, authentification multifactorielle, journal d\u2019audit exhaustif, conformité RGPD native, données hébergées dans l\u2019Union européenne.",
  },
];

export const highlights: Highlight[] = [
  {
    icon: BellRing,
    title: "Alertes et suivi proactif",
    description: "Échéances de bail, diagnostics, assurances, impayés — rien n\u2019échappe au système.",
  },
  {
    icon: TrendingUp,
    title: "Révisions indicielles automatisées",
    description: "Indices IRL/ILC/ILAT synchronisés depuis l\u2019INSEE. Détection et calcul automatique.",
  },
  {
    icon: Receipt,
    title: "Export comptable normalisé",
    description: "Fichier des Écritures Comptables conforme, prêt pour transmission à vos équipes comptables.",
  },
];

export const steps: Step[] = [
  {
    step: "1",
    title: "Diagnostic du portefeuille",
    description: "Identifiez vos sociétés, lots, baux, comptes bancaires et priorités de reprise. Un compte démo permet de tester sans partir de zéro.",
  },
  {
    step: "2",
    title: "Migration guidée",
    description: "Importez un bail PDF avec l'IA ou saisissez progressivement immeubles, lots, locataires et soldes d'ouverture.",
  },
  {
    step: "3",
    title: "Pilotage consolidé",
    description: "Activez facturation, banque, comptabilité et reporting propriétaire pour piloter chaque entité sans tableur parallèle.",
  },
];

export const useCases: UseCase[] = [
  {
    title: "Structurer la facturation et les relances d'un parc en gestion déléguée",
    profile: "Cabinet de gestion",
    challenge: "Facturation préparée à la main chaque mois et relances des impayés sans suivi structuré.",
    solution: "Facturation automatique des loyers et relances progressives à trois niveaux, avec historique par locataire.",
    outcome: "Les appels de loyer et les relances suivent un calendrier unique, consultable par toute l'équipe.",
  },
  {
    title: "Suivre la trésorerie d'une SCI familiale",
    profile: "SCI familiale",
    challenge: "Pas de vision d'ensemble des encaissements et rapprochements bancaires faits à la main.",
    solution: "Connexion bancaire et rapprochement des paiements avec les factures, société par société.",
    outcome: "Les encaissements sont rapprochés dans l'application et la trésorerie se lit sans tableur parallèle.",
  },
  {
    title: "Réunir patrimoine, comptabilité et quittancement dans un seul outil",
    profile: "Foncière privée",
    challenge: "Données réparties entre un tableur, un logiciel comptable et un outil de quittancement.",
    solution: "Patrimoine, baux, comptabilité avec export FEC et relation locataire dans un même référentiel.",
    outcome: "Un seul référentiel par société et un reporting consolidé au niveau du propriétaire.",
  },
];

export const plans: Plan[] = [
  {
    name: "Starter",
    description: "SCI et patrimoine en gestion directe",
    price: 19,
    priceYearly: 190,
    limits: "20 lots · 1 société · 2 utilisateurs",
    features: [
      "Pilotage du patrimoine",
      "Gestion des baux et locataires",
      "Facturation et quittances PDF",
      "Charges et régularisations",
      "Dossier documentaire",
      "Dataroom avec invitations",
      "Import guidé du premier bail",
      "Tableau de bord analytique",
      "Support par email",
    ],
    highlighted: false,
  },
  {
    name: "Pro",
    description: "Multi-sociétés et portefeuilles structurés",
    price: 79,
    priceYearly: 790,
    limits: "50 lots · 3 sociétés · 5 utilisateurs",
    features: [
      "Tout Starter +",
      "Comptabilité intégrée & export FEC",
      "Rapprochement bancaire automatique",
      "Recouvrement par relances progressives",
      "Portail locataire sécurisé",
      "Reporting propriétaire consolidé",
      "Dataroom avancée : signature de confidentialité par code, lecture protégée",
      "Support prioritaire",
    ],
    highlighted: false,
  },
  {
    name: "Enterprise",
    description: "Foncières, family offices et grands portefeuilles",
    price: 199,
    priceYearly: 1990,
    limits: "Lots et sociétés illimités",
    features: [
      "Tout Pro +",
      "Lots et sociétés illimités",
      "Assistant IA (chatbot, courriers, prédiction)",
      "Signature électronique des baux",
      "Dataroom investisseurs : indicateurs financiers et comparaison des offres",
      "Import documentaire assisté par IA",
      "Facture électronique via plateforme agréée et e-reporting (intégration en cours)",
      "Accès API & intégrations",
      "Support dédié",
    ],
    // Offre mise en avant (décision du propriétaire du 15/12/2026 : priorité aux grands patrimoines multi-sociétés).
    highlighted: true,
  },
];

export const faqs: Faq[] = [
  {
    q: "L'essai gratuit est-il sans engagement ?",
    a: "Oui. 14 jours avec les fonctionnalités du plan choisi à l'inscription, sans carte bancaire et sans engagement. À l'issue de l'essai, aucun prélèvement automatique : vous souscrivez si vous souhaitez continuer.",
  },
  {
    q: "Est-il possible de migrer nos données existantes ?",
    a: "Oui. Vous pouvez explorer un compte démo, importer un bail PDF avec vérification assistée par IA, puis compléter progressivement immeubles, lots, locataires, soldes d'ouverture et comptes bancaires.",
  },
  {
    q: "Quelle est la politique de sécurité des données ?",
    a: "Chiffrement AES-256-GCM pour les données bancaires, authentification multifacteur, journal d'audit exhaustif, données hébergées dans l'Union européenne et conformité RGPD native. Consultez notre page Sécurité & Conformité pour le détail.",
  },
  {
    q: "L'export FEC est-il conforme aux exigences fiscales ?",
    a: "Le Fichier des Écritures Comptables est généré nativement au format requis par l'administration fiscale française, prêt à transmettre à votre expert-comptable.",
  },
  {
    q: "Proposez-vous un accompagnement au déploiement ?",
    a: "Les clients Enterprise bénéficient d'un accompagnement personnalisé à la prise en main avec un interlocuteur dédié. Les autres plans disposent d'une documentation complète et d'un support par email.",
  },
  {
    q: "Puis-je gérer plusieurs sociétés et structures juridiques ?",
    a: "Oui. MyGestia est conçu pour le multi-sociétés. Chaque structure (SCI, SARL, SAS) dispose de sa propre comptabilité, avec consolidation au niveau propriétaire.",
  },
  {
    q: "Quelles fonctionnalités sont réservées au plan Enterprise ?",
    a: "Le plan Enterprise inclut : lots et sociétés illimités, assistant IA (chatbot, génération de courriers, prédiction des impayés), signature électronique des baux, import documentaire assisté par IA, accès API et support dédié. La facturation électronique B2B 2026 y est en cours d'intégration.",
  },
  {
    q: "À partir de quand MyGestia est-il pertinent ?",
    a: "Pour un seul logement, un outil bailleur léger peut suffire. MyGestia vise surtout les SCI, holdings, foncières privées et gestionnaires qui doivent consolider plusieurs lots, sociétés, flux bancaires et obligations comptables.",
  },
];

/** Questions de la page /pricing (affichées en H3 et reprises dans son JSON-LD FAQPage). */
export const pricingFaqs: Faq[] = [
  {
    q: "Puis-je changer d'offre à tout moment ?",
    a: "Oui. Le passage à une offre supérieure est immédiat, avec un calcul au prorata. Le passage à une offre inférieure prend effet à la fin de la période en cours.",
  },
  {
    q: "L'essai gratuit est-il vraiment sans engagement ?",
    a: "Oui. Aucune carte bancaire n'est requise pour commencer. Vous pouvez annuler à tout moment pendant les 14 jours d'essai.",
  },
  {
    q: "Mes données sont-elles en sécurité ?",
    a: "Absolument. Chiffrement AES-256 pour les données sensibles, données hébergées dans l'Union européenne, journal d'audit complet et conformité RGPD.",
  },
  {
    q: "Que se passe-t-il si je dépasse les limites de mon plan ?",
    a: "Vous serez invité à passer au plan supérieur. Vos données existantes ne seront jamais supprimées.",
  },
  {
    q: "Que comprend l'essai gratuit ?",
    a: "Pendant 14 jours, vous accédez aux fonctionnalités du plan choisi à l'inscription, avec des quotas d'IA et d'envoi d'e-mails réduits pendant l'essai. Aucune carte bancaire n'est requise et aucun prélèvement automatique n'a lieu à l'issue de l'essai : vous souscrivez si vous souhaitez continuer. Sinon, votre compte passe en lecture seule et vos données sont conservées 30 jours, puis pourront être supprimées.",
  },
  {
    q: "Quelles fonctionnalités sont réservées au plan Enterprise ?",
    a: "Le plan Enterprise inclut : lots et sociétés illimités, assistant IA (chatbot conversationnel, génération de courriers, prédiction des impayés), signature électronique des baux, import documentaire assisté par IA, accès API et intégrations, et un support dédié. La facturation électronique B2B 2026 est en cours d'intégration.",
  },
  {
    q: "Puis-je importer mes données existantes ?",
    a: "Oui. Vous pouvez commencer par un compte démo, importer un bail PDF avec vérification assistée par IA, puis compléter progressivement immeubles, lots, locataires, soldes et comptes bancaires.",
  },
  {
    q: "À partir de quand MyGestia est-il pertinent ?",
    a: "Pour un seul logement, un outil bailleur léger peut suffire. MyGestia vise surtout les portefeuilles multi-lots, SCI, holdings, foncières privées et équipes qui doivent consolider location, banque, comptabilité et reporting.",
  },
  {
    q: "Comment fonctionne l'assistant IA ?",
    a: "L'assistant IA (plan Enterprise) comprend un chatbot conversationnel pour répondre à vos questions, la génération automatique de courriers professionnels et la prédiction des risques d'impayés basée sur l'historique de paiement.",
  },
];

/* ─── JSON-LD ───────────────────────────────────────────────────────── */

export const jsonLdOrganization = {
  "@context": "https://schema.org",
  ...organizationJsonLd(),
  description: "Plateforme sécurisée de pilotage immobilier multi-sociétés pour SCI, holdings patrimoniales, foncières privées et family offices.",
};

export const jsonLdSoftware = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: APP_NAME,
  applicationCategory: "BusinessApplication",
  applicationSubCategory: "Logiciel de gestion immobilière et locative",
  operatingSystem: "Web",
  inLanguage: "fr-FR",
  url: SITE_URL,
  description:
    "Logiciel de gestion immobilière et locative en ligne pour SCI, holdings et foncières : patrimoine, baux, quittances, révisions IRL/ILC/ILAT, rapprochement bancaire, comptabilité FEC et reporting multi-sociétés.",
  featureList: [
    "Gestion multi-sociétés (SCI, holdings, foncières)",
    "Baux d'habitation, meublés, commerciaux et professionnels",
    "Appels de loyer et quittances automatiques",
    "Révisions de loyer IRL, ILC et ILAT",
    "Relances d'impayés à trois niveaux",
    "Régularisation des charges",
    "Connexion bancaire et rapprochement",
    "Comptabilité immobilière et export FEC",
    "Portail locataire",
    "Reporting propriétaire consolidé",
  ],
  publisher: organizationJsonLd(),
  offers: planOffersJsonLd(plans),
};

export const jsonLdFaq = faqPageJsonLd(faqs);

/** JSON-LD de /pricing : questions de la page. */
export const jsonLdPricingFaq = faqPageJsonLd(pricingFaqs);

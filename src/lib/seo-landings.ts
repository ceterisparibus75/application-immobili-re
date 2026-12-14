/**
 * Pages d'atterrissage de référencement (« logiciel de gestion immobilière » et requêtes voisines).
 *
 * Chaque page vise une intention de recherche distincte, avec un contenu propre (pas de
 * duplication entre pages) et ne décrit que des fonctions réellement disponibles dans
 * l'application. Les routes sont déclarées publiques dans src/lib/public-routes.ts,
 * listées dans le sitemap et reliées entre elles (pied de page, « Voir aussi »).
 */

export interface SeoLandingSection {
  title: string;
  paragraphs: string[];
  bullets?: string[];
}

export interface SeoLandingFaq {
  q: string;
  a: string;
}

export interface SeoLanding {
  slug: SeoLandingSlug;
  /** Balise <title> complète (sans gabarit). */
  metaTitle: string;
  metaDescription: string;
  /** Libellé court (fil d'Ariane, liens internes, pied de page). */
  label: string;
  eyebrow: string;
  h1: string;
  lead: string;
  sections: SeoLandingSection[];
  faqs: SeoLandingFaq[];
  /** Pages sœurs proposées en « Voir aussi ». */
  related: SeoLandingSlug[];
  /** Articles du blog liés (slugs de src/app/blog/_data/articles.ts). */
  articles: string[];
}

export const SEO_LANDING_SLUGS = [
  "logiciel-gestion-immobiliere",
  "logiciel-gestion-locative",
  "logiciel-gestion-sci",
  "logiciel-fonciere",
  "logiciel-gestion-patrimoine-immobilier",
  "logiciel-gestion-baux-commerciaux",
] as const;

export type SeoLandingSlug = (typeof SEO_LANDING_SLUGS)[number];

export const SEO_LANDINGS: Record<SeoLandingSlug, SeoLanding> = {
  "logiciel-gestion-immobiliere": {
    slug: "logiciel-gestion-immobiliere",
    metaTitle: "Logiciel de gestion immobilière en ligne pour SCI et foncières | MyGestia",
    metaDescription:
      "Logiciel de gestion immobilière en ligne : patrimoine, baux, quittances, révisions IRL/ILC, banque, comptabilité FEC et reporting multi-sociétés. Essai gratuit 14 jours.",
    label: "Logiciel de gestion immobilière",
    eyebrow: "Logiciel de gestion immobilière",
    h1: "Le logiciel de gestion immobilière pensé pour les patrimoines multi-sociétés",
    lead:
      "MyGestia réunit dans une seule application en ligne tout ce que demande la gestion d'un parc immobilier : immeubles et lots, baux et locataires, facturation des loyers, banque, comptabilité et reporting. Conçu pour les SCI, holdings patrimoniales et foncières privées qui gèrent de quelques dizaines à plusieurs centaines de lots.",
    sections: [
      {
        title: "Qu'est-ce qu'un logiciel de gestion immobilière ?",
        paragraphs: [
          "Un logiciel de gestion immobilière centralise les informations et les opérations liées à un patrimoine : description des biens, contrats de location, appels de loyer, encaissements, charges, obligations comptables et fiscales, documents et suivi des échéances. Il remplace l'empilement de tableurs, de dossiers partagés et d'outils de quittancement isolés.",
          "La différence entre deux logiciels se joue sur la profondeur du modèle de données. Un outil pour bailleur particulier gère un ou deux logements. Un logiciel de gestion immobilière professionnel doit savoir représenter plusieurs sociétés, plusieurs immeubles par société, des lots de natures différentes (habitation, commerce, bureau, parking) et consolider les chiffres au niveau du propriétaire.",
        ],
      },
      {
        title: "Ce que MyGestia gère pour vous",
        paragraphs: [
          "MyGestia couvre l'ensemble du cycle de gestion, de la description du patrimoine jusqu'à l'export comptable, avec une séparation stricte des données par société.",
        ],
        bullets: [
          "Patrimoine : immeubles, lots, surfaces, diagnostics, maintenances, états des lieux et estimation de valeur.",
          "Location : tous types de baux (habitation, meublé, commercial, professionnel, parking), locataires, garants et candidatures.",
          "Facturation : appels de loyer et quittances PDF générés automatiquement, relances à trois niveaux, prélèvement SEPA.",
          "Révisions de loyer : indices IRL, ILC et ILAT synchronisés depuis l'INSEE, calcul et proposition de la révision à la date anniversaire.",
          "Charges : provisions, clés de répartition, charges récupérables et régularisation annuelle.",
          "Banque et comptabilité : connexion bancaire, rapprochement des paiements, écritures, plan comptable immobilier et export FEC.",
          "Pilotage : tableaux de bord par société et vue propriétaire consolidée (rendement, vacance, impayés, dette, trésorerie).",
        ],
      },
      {
        title: "Pour qui ?",
        paragraphs: [
          "MyGestia s'adresse aux propriétaires et gestionnaires qui doivent tenir plusieurs entités juridiques et rendre des comptes : SCI familiales qui veulent une comptabilité propre, holdings patrimoniales qui détiennent plusieurs SCI, foncières privées et family offices qui suivent un portefeuille mixte. Pour un seul logement, un outil bailleur plus léger suffit souvent ; MyGestia devient pertinent dès qu'il faut consolider plusieurs lots, sociétés, comptes bancaires et obligations comptables.",
        ],
      },
      {
        title: "Les critères pour choisir son logiciel de gestion immobilière",
        paragraphs: [
          "Avant de choisir, vérifiez que le logiciel gère vos structures juridiques réelles (une comptabilité par société), qu'il produit un FEC exploitable par votre expert-comptable, qu'il automatise les révisions indicielles et les relances, qu'il se connecte à vos banques et qu'il protège les données sensibles (chiffrement des IBAN, double authentification, hébergement dans l'Union européenne). La reprise de l'existant compte aussi : MyGestia propose un compte de démonstration et l'import assisté d'un bail PDF pour démarrer sans tout ressaisir.",
        ],
      },
      {
        title: "Sécurité et conformité",
        paragraphs: [
          "Les coordonnées bancaires sont chiffrées en AES-256-GCM, l'authentification à deux facteurs est disponible pour chaque utilisateur, chaque modification est tracée dans un journal d'audit et les données sont hébergées dans l'Union européenne. Les durées de conservation suivent le RGPD et les droits d'accès se règlent par société et par module.",
        ],
      },
    ],
    faqs: [
      {
        q: "Combien coûte un logiciel de gestion immobilière comme MyGestia ?",
        a: "L'offre Starter commence à 19 € HT par mois (20 lots, 1 société), l'offre Pro à 79 € HT par mois (50 lots, 3 sociétés, comptabilité et rapprochement bancaire) et l'offre Enterprise à 199 € HT par mois (lots et sociétés illimités). Chaque offre s'essaie gratuitement pendant 14 jours, sans carte bancaire.",
      },
      {
        q: "Le logiciel fonctionne-t-il en ligne ?",
        a: "Oui. MyGestia est une application web (SaaS) accessible depuis un navigateur sur ordinateur, tablette ou mobile, sans installation. Les mises à jour sont automatiques.",
      },
      {
        q: "Peut-on gérer plusieurs SCI dans le même compte ?",
        a: "Oui. Chaque société dispose de son patrimoine, de ses baux, de ses comptes bancaires et de sa comptabilité, et la vue propriétaire consolide l'ensemble.",
      },
      {
        q: "Le logiciel remplace-t-il l'expert-comptable ?",
        a: "Non. MyGestia tient une comptabilité de gestion fiable et produit le FEC ; l'expert-comptable l'exploite pour les comptes annuels et les déclarations fiscales, sans ressaisie.",
      },
    ],
    related: ["logiciel-gestion-locative", "logiciel-gestion-sci", "logiciel-fonciere", "logiciel-gestion-patrimoine-immobilier"],
    articles: ["choisir-logiciel-gestion-immobiliere", "tableur-ou-logiciel-gestion-locative", "gerer-fonciere-multi-immeubles"],
  },

  "logiciel-gestion-locative": {
    slug: "logiciel-gestion-locative",
    metaTitle: "Logiciel de gestion locative : baux, quittances, relances | MyGestia",
    metaDescription:
      "Logiciel de gestion locative pour propriétaires et SCI : quittances automatiques, révision IRL, relances d'impayés, régularisation des charges, portail locataire. 14 jours d'essai.",
    label: "Logiciel de gestion locative",
    eyebrow: "Gestion locative",
    h1: "Logiciel de gestion locative : automatisez loyers, quittances et relances",
    lead:
      "Appels de loyer, quittances, révisions annuelles, régularisation des charges, relances : la gestion locative est faite de tâches répétitives où une erreur coûte cher. MyGestia les automatise et garde l'historique de chaque bail.",
    sections: [
      {
        title: "Le quittancement sans ressaisie",
        paragraphs: [
          "Chaque bail porte son loyer, ses provisions sur charges, sa périodicité et son mode de paiement. Les appels de loyer sont préparés automatiquement à chaque échéance, puis les quittances PDF sont émises dès que le paiement est constaté. Les paiements partiels restent suivis : le compte locataire montre à tout moment ce qui est dû, payé et restant.",
        ],
      },
      {
        title: "Révision du loyer à la date anniversaire",
        paragraphs: [
          "Les indices IRL (habitation), ILC (commerces) et ILAT (activités tertiaires) sont repris de l'INSEE. À l'approche de la date anniversaire, MyGestia calcule le nouveau loyer avec l'indice de référence prévu au bail et vous le propose avant application : plus d'oubli de révision, plus d'erreur de trimestre.",
        ],
      },
      {
        title: "Relances d'impayés progressives",
        paragraphs: [
          "Un retard de paiement déclenche un parcours de relance à trois niveaux, du simple rappel à la mise en demeure, avec des modèles de courriers conformes. Chaque envoi est tracé et la preuve d'envoi conservée, ce qui facilite un éventuel recouvrement.",
        ],
      },
      {
        title: "Charges et régularisation annuelle",
        paragraphs: [
          "Les dépenses sont affectées par immeuble et réparties selon des clés (tantièmes, surfaces, forfaits). En fin d'exercice, la régularisation compare provisions appelées et charges réelles récupérables, puis génère le décompte et la facture ou l'avoir pour chaque locataire.",
        ],
      },
      {
        title: "Tous les baux, de l'habitation au commercial",
        paragraphs: [
          "MyGestia gère les baux d'habitation vides et meublés, les baux commerciaux et professionnels, les parkings et la location saisonnière, avec leurs règles propres (indice, TVA, dépôt de garantie, durée).",
        ],
        bullets: [
          "Candidatures locataires : pipeline de sélection et analyse des dossiers.",
          "États des lieux, diagnostics et documents attachés au lot et au bail.",
          "Portail locataire sécurisé : quittances, documents et demandes en ligne.",
          "Prélèvement SEPA et rapprochement bancaire automatique des loyers reçus.",
        ],
      },
    ],
    faqs: [
      {
        q: "Quelle différence avec une agence de gestion locative ?",
        a: "Une agence gère vos biens pour votre compte contre des honoraires. MyGestia est un logiciel : vous gardez la main et automatisez les tâches, pour un abonnement mensuel fixe.",
      },
      {
        q: "Les quittances de loyer sont-elles générées automatiquement ?",
        a: "Oui. La quittance est produite en PDF dès que le paiement complet du terme est enregistré, manuellement ou par rapprochement bancaire, et peut être envoyée au locataire par courriel ou consultée sur son portail.",
      },
      {
        q: "La révision IRL est-elle automatique ?",
        a: "Le calcul l'est : MyGestia récupère l'indice publié par l'INSEE et propose le nouveau loyer à la date anniversaire. Vous validez avant application.",
      },
      {
        q: "Le logiciel convient-il à un seul appartement ?",
        a: "Il le peut, mais il est surtout conçu pour les portefeuilles de plusieurs lots et sociétés. Pour un unique logement, un outil plus simple peut suffire.",
      },
    ],
    related: ["logiciel-gestion-immobiliere", "logiciel-gestion-sci", "logiciel-gestion-baux-commerciaux"],
    articles: ["tableur-ou-logiciel-gestion-locative", "indices-irl-ilc-ilat-revisions-loyer", "digitalisation-gestion-locative-2026"],
  },

  "logiciel-gestion-sci": {
    slug: "logiciel-gestion-sci",
    metaTitle: "Logiciel de gestion de SCI : loyers, comptabilité, emprunts | MyGestia",
    metaDescription:
      "Logiciel pour gérer une ou plusieurs SCI : loyers et quittances, comptabilité par société, export FEC, rapprochement bancaire et vue consolidée de vos sociétés. Essai gratuit.",
    label: "Logiciel de gestion de SCI",
    eyebrow: "SCI",
    h1: "Logiciel de gestion de SCI : une comptabilité propre pour chaque société",
    lead:
      "Une SCI, c'est une personne morale avec ses comptes, ses obligations et ses associés. MyGestia tient chaque SCI séparément, de la location à la comptabilité, et vous donne une vue d'ensemble lorsque vous en détenez plusieurs.",
    sections: [
      {
        title: "Une SCI, un dossier complet",
        paragraphs: [
          "Chaque SCI a son patrimoine, ses baux, ses comptes bancaires, ses emprunts et sa comptabilité. Les données ne se mélangent jamais d'une société à l'autre, ce qui facilite la tenue des comptes, la préparation de l'assemblée annuelle et les échanges avec l'expert-comptable.",
        ],
      },
      {
        title: "Comptabilité et export FEC",
        paragraphs: [
          "Les loyers facturés, les paiements reçus, les charges et les échéances d'emprunt alimentent les écritures dans un plan comptable immobilier. Le rapprochement bancaire relie chaque mouvement à sa pièce. En fin d'exercice, le Fichier des Écritures Comptables est exporté au format attendu par l'administration et par votre cabinet comptable.",
        ],
      },
      {
        title: "SCI à l'IR ou à l'IS",
        paragraphs: [
          "Que la SCI relève de l'impôt sur le revenu (revenus fonciers déclarés par les associés) ou de l'impôt sur les sociétés (comptabilité commerciale complète), MyGestia fournit les données de gestion nécessaires : loyers encaissés, charges par nature, intérêts d'emprunt, travaux. Le choix des options fiscales et les déclarations restent du ressort de votre conseil.",
        ],
      },
      {
        title: "Plusieurs SCI, une vue propriétaire",
        paragraphs: [
          "Les familles et holdings détiennent souvent plusieurs SCI. La vue propriétaire consolide loyers, vacance, impayés, dette et trésorerie de toutes les sociétés, tout en conservant le détail par entité.",
        ],
        bullets: [
          "Tableau d'amortissement des emprunts et capital restant dû par société.",
          "Estimation de la valeur du patrimoine et suivi du ratio d'endettement (LTV).",
          "Accès du gérant et des autres utilisateurs réglable par société et par module.",
          "Documents de la société (statuts, actes, baux) classés et partagés de façon sécurisée.",
        ],
      },
    ],
    faqs: [
      {
        q: "Combien de SCI puis-je gérer ?",
        a: "Une société avec l'offre Starter, trois avec l'offre Pro, et un nombre illimité avec l'offre Enterprise.",
      },
      {
        q: "Mon expert-comptable peut-il récupérer les données ?",
        a: "Oui, via l'export FEC standard, accepté par tous les logiciels comptables du marché.",
      },
      {
        q: "Le logiciel gère-t-il les emprunts de la SCI ?",
        a: "Oui : tableau d'amortissement, ventilation capital et intérêts, capital restant dû et suivi de l'endettement par société.",
      },
    ],
    related: ["logiciel-gestion-immobiliere", "logiciel-gestion-patrimoine-immobilier", "logiciel-gestion-locative"],
    articles: ["comptabilite-immobiliere-fec-tva", "choisir-logiciel-gestion-immobiliere"],
  },

  "logiciel-fonciere": {
    slug: "logiciel-fonciere",
    metaTitle: "Logiciel pour foncière privée et family office | MyGestia",
    metaDescription:
      "Logiciel de gestion pour foncière privée et family office : portefeuille multi-sociétés, reporting consolidé, rapprochement bancaire, comptabilité FEC, baux commerciaux et habitation.",
    label: "Logiciel pour foncière",
    eyebrow: "Foncières et family offices",
    h1: "Logiciel de gestion pour foncières privées et family offices",
    lead:
      "Une foncière pilote un portefeuille : plusieurs sociétés, des actifs de natures différentes, de la dette et des comptes à rendre. MyGestia donne un référentiel unique et un reporting consolidé, sans tableur parallèle.",
    sections: [
      {
        title: "Un référentiel unique pour tout le portefeuille",
        paragraphs: [
          "Propriétaire, sociétés, immeubles, lots, baux : la hiérarchie du portefeuille est représentée telle qu'elle existe juridiquement. Chaque indicateur se lit à chaque niveau et se consolide automatiquement vers le haut.",
        ],
      },
      {
        title: "Reporting consolidé",
        paragraphs: [
          "Les tableaux de bord affichent l'état locatif, le taux d'occupation, les impayés, le rendement, la dette, la trésorerie et les échéances à venir (fins de bail, révisions, diagnostics, assurances). Les rapports s'exportent pour les associés, les investisseurs ou les banques.",
        ],
      },
      {
        title: "Portefeuilles mixtes",
        paragraphs: [
          "Commerces, bureaux, logements, parkings : chaque type de bail applique ses règles (indice ILC ou ILAT pour le tertiaire, IRL pour l'habitation, TVA sur option pour les locaux professionnels).",
        ],
      },
      {
        title: "Gouvernance et sécurité",
        paragraphs: [
          "Droits d'accès par société et par module, double authentification, journal d'audit de toutes les modifications, chiffrement des coordonnées bancaires et hébergement dans l'Union européenne.",
        ],
        bullets: [
          "Data room sécurisée pour partager des documents lors d'un financement ou d'une cession.",
          "Signature électronique des documents (offre Enterprise).",
          "Accès API pour alimenter vos outils internes (offre Enterprise).",
        ],
      },
    ],
    faqs: [
      {
        q: "MyGestia convient-il à un portefeuille de plusieurs centaines de lots ?",
        a: "Oui. L'offre Enterprise ne limite ni le nombre de lots ni le nombre de sociétés, et inclut un accompagnement au déploiement.",
      },
      {
        q: "Peut-on suivre l'endettement du portefeuille ?",
        a: "Oui : emprunts par société, tableaux d'amortissement, capital restant dû et ratio d'endettement rapporté à la valeur estimée des actifs.",
      },
      {
        q: "Les investisseurs peuvent-ils accéder aux documents ?",
        a: "Vous pouvez partager une data room par lien sécurisé, sans leur ouvrir l'application.",
      },
    ],
    related: ["logiciel-gestion-patrimoine-immobilier", "logiciel-gestion-baux-commerciaux", "logiciel-gestion-immobiliere"],
    articles: ["gerer-fonciere-multi-immeubles", "comptabilite-immobiliere-fec-tva"],
  },

  "logiciel-gestion-patrimoine-immobilier": {
    slug: "logiciel-gestion-patrimoine-immobilier",
    metaTitle: "Logiciel de gestion de patrimoine immobilier | MyGestia",
    metaDescription:
      "Logiciel de gestion de patrimoine immobilier : inventaire des biens, valeur estimée, emprunts, rendement, trésorerie et vue consolidée de toutes vos sociétés. Essai 14 jours.",
    label: "Gestion de patrimoine immobilier",
    eyebrow: "Patrimoine immobilier",
    h1: "Logiciel de gestion de patrimoine immobilier : pilotez vos biens comme un portefeuille",
    lead:
      "Savoir ce que vaut votre patrimoine, ce qu'il rapporte et ce qu'il doit encore : MyGestia rassemble biens, revenus, dettes et valeur estimée pour donner une lecture d'investisseur de votre immobilier.",
    sections: [
      {
        title: "L'inventaire complet de vos biens",
        paragraphs: [
          "Immeubles, lots, surfaces, diagnostics, travaux, assurances et documents sont rattachés au bon bien et à la bonne société. Les échéances (diagnostics, assurances, fins de bail) déclenchent des alertes avant qu'il soit trop tard.",
        ],
      },
      {
        title: "Valeur, rendement et endettement",
        paragraphs: [
          "Une estimation de la valeur de chaque bien, assistée par l'IA, permet de suivre l'évolution du patrimoine. Rapportée aux loyers et aux emprunts, elle donne le rendement brut, le cash-flow et le ratio d'endettement (LTV), par bien, par société et pour l'ensemble.",
        ],
      },
      {
        title: "Trésorerie et cash-flow",
        paragraphs: [
          "Les comptes bancaires connectés alimentent un suivi de trésorerie par catégorie (loyers, charges, travaux, échéances d'emprunt, fiscalité). Vous voyez d'où vient et où part l'argent, société par société.",
        ],
      },
      {
        title: "Préparer les décisions",
        paragraphs: [
          "Vendre, refinancer, réaliser des travaux, restructurer les sociétés : les données consolidées et les rapports exportables servent de base aux échanges avec votre banquier, votre notaire ou votre conseil en gestion de patrimoine.",
        ],
      },
    ],
    faqs: [
      {
        q: "MyGestia est-il un logiciel pour conseillers en gestion de patrimoine ?",
        a: "Non. MyGestia s'adresse aux détenteurs et gestionnaires d'immeubles : il gère les biens, les baux, la banque et la comptabilité. Il complète le travail de votre conseil sans le remplacer.",
      },
      {
        q: "L'estimation de valeur est-elle une expertise ?",
        a: "Non. C'est une estimation indicative assistée par l'IA pour suivre l'évolution du patrimoine ; elle ne remplace pas une expertise immobilière.",
      },
      {
        q: "Peut-on suivre des biens détenus en direct et en société ?",
        a: "Oui. Chaque structure de détention est représentée et la vue propriétaire les consolide.",
      },
    ],
    related: ["logiciel-fonciere", "logiciel-gestion-sci", "logiciel-gestion-immobiliere"],
    articles: ["gerer-fonciere-multi-immeubles", "choisir-logiciel-gestion-immobiliere"],
  },

  "logiciel-gestion-baux-commerciaux": {
    slug: "logiciel-gestion-baux-commerciaux",
    metaTitle: "Logiciel de gestion des baux commerciaux : ILC, ILAT, TVA | MyGestia",
    metaDescription:
      "Gérez vos baux commerciaux et professionnels : révision ILC/ILAT, échéances de bail, TVA sur loyers, refacturation des charges, dépôts de garantie. Essai gratuit 14 jours.",
    label: "Gestion des baux commerciaux",
    eyebrow: "Baux commerciaux",
    h1: "Logiciel de gestion des baux commerciaux et professionnels",
    lead:
      "Révision indicielle, échéances, TVA, refacturation des charges : les baux commerciaux demandent un suivi précis. MyGestia en automatise le calcul et le suivi.",
    sections: [
      {
        title: "Révision ILC et ILAT",
        paragraphs: [
          "Les indices des loyers commerciaux (ILC) et des activités tertiaires (ILAT) sont repris de l'INSEE. MyGestia calcule la révision selon l'indice de référence et la date prévus au bail, et vous la propose avant application.",
        ],
      },
      {
        title: "Échéances et vie du bail",
        paragraphs: [
          "Date de prise d'effet, durée et date de fin sont suivies, avec des alertes avant l'échéance du bail. Les changements de locataire et les événements de la vie du bail restent historisés sur le lot.",
        ],
      },
      {
        title: "TVA et facturation",
        paragraphs: [
          "Les loyers soumis à TVA sur option sont facturés hors taxes et TTC, avec des factures conformes et l'intégration progressive de la facturation électronique entre entreprises prévue par la réforme.",
        ],
      },
      {
        title: "Charges et dépôts de garantie",
        paragraphs: [
          "Les charges refacturables prévues au bail sont réparties selon des clés puis régularisées. Les dépôts de garantie sont suivis bail par bail.",
        ],
        bullets: [
          "Locaux commerciaux, bureaux, locaux d'activité et baux professionnels.",
          "Suivi des impayés et relances progressives adaptées aux entreprises locataires.",
          "Vue consolidée de l'état locatif commercial par immeuble et par société.",
        ],
      },
    ],
    faqs: [
      {
        q: "Quelle différence entre ILC et ILAT ?",
        a: "L'ILC s'applique aux activités commerciales et artisanales, l'ILAT aux activités tertiaires (bureaux, professions libérales, entrepôts). Le bail précise l'indice applicable ; MyGestia utilise celui renseigné sur le bail.",
      },
      {
        q: "Le logiciel gère-t-il la TVA sur les loyers ?",
        a: "Oui. Le régime de TVA se règle par bail et la facturation applique le taux prévu.",
      },
      {
        q: "Peut-on gérer habitation et commerce dans le même immeuble ?",
        a: "Oui. Chaque lot porte son propre bail et ses propres règles, ce qui convient aux immeubles mixtes.",
      },
    ],
    related: ["logiciel-fonciere", "logiciel-gestion-locative", "logiciel-gestion-immobiliere"],
    articles: ["indices-irl-ilc-ilat-revisions-loyer", "comptabilite-immobiliere-fec-tva"],
  },
};

export function getSeoLanding(slug: SeoLandingSlug): SeoLanding {
  return SEO_LANDINGS[slug];
}

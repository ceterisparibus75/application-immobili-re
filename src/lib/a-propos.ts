/**
 * Contenu de la page « À propos » (/a-propos), source unique pour la page et pour
 * /llms-full.txt.
 *
 * Règle de contenu (15/12/2026) : uniquement le message du propriétaire (« foncière
 * familiale n'ayant pas trouvé les outils nécessaires et adaptés à la gestion de son
 * patrimoine ») et des faits déjà publics (mentions légales, PUBLISHER). Aucune date
 * de création, aucun chiffre, aucun autre nom.
 */
import { PUBLISHER, PUBLISHER_LEGAL_IDENTITY, SITE_NAME } from "@/lib/seo";

export const A_PROPOS_PATH = "/a-propos";

export const A_PROPOS = {
  title: "À propos",
  metaTitle: `À propos de ${SITE_NAME} : un logiciel né d'une foncière familiale`,
  metaDescription:
    `${SITE_NAME} est né des besoins d'une foncière familiale qui n'avait pas trouvé les outils nécessaires et adaptés à la gestion de son patrimoine immobilier. Édité par ${PUBLISHER.legalName}, à Saint-Denis (La Réunion).`,
  h1: `À propos de ${SITE_NAME}`,
  lead:
    `${SITE_NAME} est né d'un besoin concret : celui d'une foncière familiale qui n'a pas trouvé les outils nécessaires et adaptés à la gestion de son patrimoine.`,
  sections: [
    {
      title: "Une foncière familiale à l'origine du projet",
      paragraphs: [
        "Gérer un patrimoine immobilier familial demande de suivre, au même endroit, les biens, les baux, les locataires, les encaissements et la comptabilité de chaque société qui le détient.",
        `Elle n'a pas trouvé d'outils à la fois complets et adaptés à cet usage. ${SITE_NAME} est la réponse à ce constat : un logiciel conçu à partir des besoins réels de cette gestion.`,
      ],
    },
    {
      title: "Un outil pensé pour les patrimoines structurés",
      paragraphs: [
        `${SITE_NAME} reprend les exigences de cette gestion au quotidien : distinguer chaque société tout en gardant une vue d'ensemble, appeler les loyers et suivre les paiements, réviser les loyers, répartir les charges, tenir une comptabilité exploitable et rendre compte aux associés.`,
        "Il s'adresse aux SCI, holdings patrimoniales, foncières privées et family offices qui partagent ces besoins.",
      ],
    },
    {
      title: `Qui édite ${SITE_NAME}`,
      paragraphs: [
        `${SITE_NAME} est édité par ${PUBLISHER_LEGAL_IDENTITY}, dont le siège est situé ${PUBLISHER.streetAddress}, ${PUBLISHER.postalCode} ${PUBLISHER.locality} (${PUBLISHER.region}). Son dirigeant est ${PUBLISHER.founder.name}.`,
      ],
    },
  ],
} as const;

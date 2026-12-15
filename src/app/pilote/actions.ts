"use server";

import { envoiAutorise, envoyerAuContact, MESSAGE_TROP_D_ENVOIS } from "@/lib/formulaire-public";
import {
  candidaturePiloteSchema,
  htmlCandidature,
  lireCandidature,
  objetCandidature,
  texteCandidature,
} from "@/lib/pilote";

export type EtatCandidature = {
  success: boolean;
  error?: string;
  /** Valeurs saisies, renvoyées en cas d'erreur pour ne pas vider le formulaire. */
  valeurs?: Record<string, string>;
};

/**
 * Candidature au programme pilote (pages /pilote et /pilote/sci) : même circuit que le
 * formulaire de contact (champ piège, limite par adresse IP, envoi à l'adresse de contact),
 * objet « Candidature pilote — Entreprise » ou « — SCI », paramètres UTM transmis.
 */
export async function envoyerCandidaturePilote(
  _prevState: EtatCandidature,
  formData: FormData
): Promise<EtatCandidature> {
  // Champ piège : rempli uniquement par les robots. Succès simulé, rien n'est transmis.
  const piege = formData.get("website");
  if (typeof piege === "string" && piege.trim() !== "") {
    return { success: true };
  }

  const saisie = lireCandidature(formData);
  const valeurs = Object.fromEntries(
    Object.entries(saisie).filter((e): e is [string, string] => typeof e[1] === "string")
  );

  if (!(await envoiAutorise("pilote"))) {
    return { success: false, error: MESSAGE_TROP_D_ENVOIS, valeurs };
  }

  const parsed = candidaturePiloteSchema.safeParse(saisie);
  if (!parsed.success) {
    return { success: false, error: parsed.error.errors.map((e) => e.message).join(". "), valeurs };
  }

  const candidature = parsed.data;
  const envoi = await envoyerAuContact({
    nomExpediteur: "MyGestia Pilote",
    replyTo: candidature.email,
    subject: objetCandidature(candidature),
    html: htmlCandidature(candidature),
    text: texteCandidature(candidature),
    journal: "envoyerCandidaturePilote",
  });
  if (!envoi.ok) return { success: false, error: envoi.error, valeurs };

  return { success: true };
}

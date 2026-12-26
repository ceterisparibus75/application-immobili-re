"use server";

import { solutions } from "@/components/landing/solution-quote";
import { z } from "zod";
import { redirect } from "next/navigation";
import { escapeHtml } from "@/lib/html-escape";
import { envoiAutorise, envoyerAuContact, MESSAGE_TROP_D_ENVOIS } from "@/lib/formulaire-public";

const contactSchema = z.object({
  firstName: z.string().min(2, "Prénom requis").max(100, "Prénom trop long"),
  name: z.string().min(2, "Nom requis").max(100, "Nom trop long"),
  email: z.string().email("Email invalide").max(254, "Email trop long"),
  society: z.string().min(2, "Société requise").max(200, "Nom de société trop long"),
  portfolioSize: z.enum(["none", "<10", "10-50", "50-200", "200+"], {
    errorMap: () => ({ message: "Taille du portefeuille requise" }),
  }),
  plan: z.enum(["starter", "pro", "enterprise", "unknown", "dataroom", "transfert", "marque"], {
    errorMap: () => ({ message: "Plan requis" }),
  }),
  message: z
    .string()
    .min(10, "Message trop court (10 caractères minimum)")
    .max(5000, "Message trop long (5 000 caractères maximum)"),
  rgpd: z.literal("on", { errorMap: () => ({ message: "Vous devez accepter la politique de confidentialité" }) }),
});

const PLAN_LABELS: Record<string, string> = {
  starter: "Starter — 19 € HT/mois",
  pro: "Pro — 79 € HT/mois",
  enterprise: "Enterprise — 199 € HT/mois",
  unknown: "Je ne sais pas encore",
  dataroom: solutions.dataroom,
  transfert: solutions.transfert,
  marque: solutions.marque,
};

const PORTFOLIO_LABELS: Record<string, string> = {
  none: "Sans portefeuille immobilier",
  "<10": "Moins de 10 lots",
  "10-50": "10 à 50 lots",
  "50-200": "50 à 200 lots",
  "200+": "Plus de 200 lots",
};

export async function sendContactEmail(
  _prevState: { success: boolean; error?: string },
  formData: FormData
): Promise<{ success: boolean; error?: string }> {
  // Champ piège : rempli uniquement par les robots. On simule un envoi réussi
  // sans rien transmettre, pour ne pas leur indiquer qu'ils ont été repérés.
  const honeypot = formData.get("website");
  if (typeof honeypot === "string" && honeypot.trim() !== "") {
    redirect("/contact/merci");
  }

  // Limite d'envoi par adresse IP (5 messages par tranche de 5 minutes).
  if (!(await envoiAutorise("contact"))) {
    return { success: false, error: MESSAGE_TROP_D_ENVOIS };
  }

  const raw = {
    firstName: formData.get("firstName"),
    name: formData.get("name"),
    email: formData.get("email"),
    society: formData.get("society"),
    portfolioSize: formData.get("portfolioSize"),
    plan: formData.get("plan"),
    message: formData.get("message"),
    rgpd: formData.get("rgpd"),
  };

  const parsed = contactSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.errors.map((e) => e.message).join(". "),
    };
  }

  const { firstName, name, email, society, portfolioSize, plan, message } = parsed.data;
  // Valeurs saisies échappées avant insertion dans le corps HTML de l'email.
  const safe = {
    firstName: escapeHtml(firstName),
    name: escapeHtml(name),
    email: escapeHtml(email),
    society: escapeHtml(society),
    message: escapeHtml(message),
  };

  const html = `<!DOCTYPE html>
<html lang="fr">
<head><meta charset="UTF-8" /><title>Nouveau contact MyGestia</title></head>
<body style="font-family:Inter,sans-serif;background:#F9FAFB;padding:32px 16px;margin:0;">
  <div style="max-width:600px;margin:0 auto;background:#fff;border-radius:8px;padding:40px;border:1px solid #E2E8F0;">
    <h1 style="font-size:22px;font-weight:700;color:#0C2340;margin:0 0 8px;">Nouvelle demande de contact</h1>
    <p style="color:#64748B;font-size:14px;margin:0 0 28px;">Reçu depuis le formulaire mygestia.immo/contact</p>

    <table style="width:100%;border-collapse:collapse;font-size:14px;">
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #F1F5F9;color:#64748B;width:40%;">Nom</td>
        <td style="padding:10px 0;border-bottom:1px solid #F1F5F9;color:#0F172A;font-weight:600;">${safe.firstName} ${safe.name}</td>
      </tr>
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #F1F5F9;color:#64748B;">Email</td>
        <td style="padding:10px 0;border-bottom:1px solid #F1F5F9;color:#0F172A;font-weight:600;">${safe.email}</td>
      </tr>
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #F1F5F9;color:#64748B;">Société</td>
        <td style="padding:10px 0;border-bottom:1px solid #F1F5F9;color:#0F172A;font-weight:600;">${safe.society}</td>
      </tr>
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #F1F5F9;color:#64748B;">Portefeuille</td>
        <td style="padding:10px 0;border-bottom:1px solid #F1F5F9;color:#0F172A;font-weight:600;">${PORTFOLIO_LABELS[portfolioSize]}</td>
      </tr>
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #F1F5F9;color:#64748B;">Plan d'intérêt</td>
        <td style="padding:10px 0;border-bottom:1px solid #F1F5F9;color:#0F172A;font-weight:600;">${PLAN_LABELS[plan]}</td>
      </tr>
    </table>

    <div style="margin-top:24px;">
      <p style="font-size:13px;color:#64748B;margin:0 0 8px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;">Message</p>
      <div style="background:#F8FAFC;border-radius:6px;padding:16px;font-size:14px;color:#334155;line-height:1.7;white-space:pre-wrap;">${safe.message}</div>
    </div>

    <div style="margin-top:28px;padding-top:20px;border-top:1px solid #F1F5F9;">
      <a href="mailto:${safe.email}" style="display:inline-block;background:linear-gradient(135deg,#1B4F8A,#22B8CF);color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px;">
        Répondre à ${safe.firstName}
      </a>
    </div>
  </div>
</body>
</html>`;

  const envoi = await envoyerAuContact({
    nomExpediteur: "MyGestia Contact",
    replyTo: email,
    subject: `[MyGestia] Demande de ${firstName} ${name} — ${PLAN_LABELS[plan]}`,
    html,
    journal: "sendContactEmail",
  });
  if (!envoi.ok) return { success: false, error: envoi.error };

  redirect("/contact/merci");
}

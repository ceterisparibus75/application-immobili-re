// Fixed exercise only. No journal, message body or account data enters this module.
export const companies = ["Atlas", "Boréal"] as const;
export type DemoContext = {
  company: typeof companies[number];
  session: "Matin" | "Soir";
  event: string;
  version: string;
};

const examples = [
  ["Courriel", "09:10", "Accusé de remise absent", "le journal d’envoi et l’accusé du destinataire"],
  ["Appel externe", "10:20", "Réponse finale absente", "la requête et le journal du service destinataire"],
  ["Courriel", "11:30", "Dépôt seul signalé", "le dépôt et la preuve de remise de cette version"],
  ["Appel externe", "14:40", "Délai dépassé", "l’heure de la demande et le résultat côté destinataire"],
  ["Courriel", "16:50", "Référence de réception ambiguë", "la référence du message et celle du justificatif"],
] as const;

export function demoJournal(company: DemoContext["company"]) {
  const prefix = company === "Atlas" ? "AT" : "BO";
  return examples.map(([channel, time, missing, check], index) => ({
    company, channel, missing, check,
    event: prefix + "-" + (index + 1),
    source: "Journal fictif " + prefix + "-" + (index + 1),
    date: (company === "Atlas" ? "27" : "28") + "/12/2026 à " + time + " (Paris)",
    version: "v" + (index % 2 + 1),
  }));
}

export type DemoEntry = ReturnType<typeof demoJournal>[number];
export const questions = {
  review: "Que faut-il vérifier ?",
  silence: "Le silence prouve-t-il la remise ?",
  retry: "Puis-je relancer maintenant ?",
} as const;

export function reviewDemo(
  context: DemoContext, snapshot: DemoContext, rows: readonly DemoEntry[],
  question: keyof typeof questions,
) {
  if (!companies.includes(context.company) || !["Matin", "Soir"].includes(context.session)
    || context.company !== snapshot.company || context.session !== snapshot.session
    || context.event !== snapshot.event || context.version !== snapshot.version
    || !Object.hasOwn(questions, question)) return null;

  const matches = rows.filter(row => row.company === context.company && row.event === context.event);
  const known = demoJournal(context.company).find(row => row.event === context.event);
  if (!known || matches.length !== 1 || known.version !== context.version
    || (Object.keys(known) as (keyof DemoEntry)[]).some(key => matches[0][key] !== known[key])) return null;

  return {
    entry: known,
    answer: {
      review: "Le résultat reste incertain.",
      silence: "Non. Une absence de réponse ne confirme ni remise ni échec.",
      retry: "Impossible de recommander une relance. Une seconde tentative risque de créer un doublon.",
    }[question],
    advice: "Demandez à une personne habilitée de comparer " + known.check + " avant toute décision.",
  };
}

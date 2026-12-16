import { z } from "zod";

/**
 * Bornes des conversations envoyées à l'IA (assistant, chat sur document) :
 * chaque requête renvoie tout l'historique, son coût croît avec sa taille.
 *
 * - la question posée (dernier message) est limitée à 4 000 caractères (refus au-delà) ;
 * - une ANCIENNE question trop longue (déjà refusée, renvoyée par un client) est
 *   écartée avec la réponse qui la suit, au lieu de faire échouer toute la
 *   conversation (audit A262 du 16/12/2026) ;
 * - l'historique est réduit côté serveur : 20 derniers messages au plus,
 *   réponses de l'assistant tronquées, et les plus anciens retirés tant que
 *   le total dépasse 24 000 caractères. La conversation continue sans erreur.
 * - une conversation de plus de 200 messages n'est plus refusée (audit A262 bis
 *   du 16/12/2026 : au 101e échange, toute question était rejetée « Conversation
 *   trop longue ») : seuls les 200 derniers éléments sont examinés, puis réduits
 *   comme ci-dessus. Le message courant est toujours conservé.
 */
export const AI_CHAT_MAX_MESSAGES = 20;
export const AI_CHAT_MAX_MESSAGE_LENGTH = 4000;
export const AI_CHAT_MAX_TOTAL_LENGTH = 24_000;
/** Anti-abus : au-delà, seuls les derniers éléments du tableau sont examinés (jamais de refus). */
const AI_CHAT_MAX_RAW_MESSAGES = 200;

type RawMessage = { role?: unknown; content?: unknown };

function isOversizedQuestion(message: RawMessage | undefined): boolean {
  return message?.role === "user" && typeof message.content === "string"
    && message.content.trim().length > AI_CHAT_MAX_MESSAGE_LENGTH;
}

/**
 * Écarte les anciennes questions trop longues (jamais la dernière, qui reste
 * refusée par le schéma) et la réponse de l'assistant qui suit chacune.
 */
function dropOversizedQuestions<T extends RawMessage>(messages: readonly T[]): T[] {
  const kept: T[] = [];
  for (let i = 0; i < messages.length; i++) {
    const isLast = i === messages.length - 1;
    if (!isLast && isOversizedQuestion(messages[i])) {
      if (messages[i + 1]?.role === "assistant" && i + 1 < messages.length - 1) i++;
      continue;
    }
    kept.push(messages[i]);
  }
  return kept;
}

function trimHistory(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const messages = dropOversizedQuestions((value as RawMessage[]).slice(-AI_CHAT_MAX_RAW_MESSAGES)).slice(-AI_CHAT_MAX_MESSAGES).map((message, index, list) => {
    const isLast = index === list.length - 1;
    if (!isLast && message?.role === "assistant" && typeof message.content === "string") {
      return { ...message, content: message.content.slice(0, AI_CHAT_MAX_MESSAGE_LENGTH) };
    }
    return message;
  });
  const length = (message: RawMessage) => (typeof message?.content === "string" ? message.content.length : 0);
  let total = messages.reduce((sum, message) => sum + length(message), 0);
  while (messages.length > 1 && total > AI_CHAT_MAX_TOTAL_LENGTH) {
    total -= length(messages.shift() as RawMessage);
  }
  // L'API attend une conversation qui commence par l'utilisateur.
  while (messages.length > 1 && messages[0]?.role !== "user") messages.shift();
  return messages;
}

const aiChatMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z
    .string()
    .trim()
    .min(1, "Message vide")
    .max(AI_CHAT_MAX_MESSAGE_LENGTH, `Message trop long (${AI_CHAT_MAX_MESSAGE_LENGTH} caractères au maximum)`),
});

export const aiChatRequestSchema = z.object({
  messages: z.preprocess(
    trimHistory,
    z
      .array(aiChatMessageSchema)
      .min(1, "Aucun message")
      .max(AI_CHAT_MAX_MESSAGES, "Conversation trop longue : commencez une nouvelle conversation")
      .refine((messages) => messages[messages.length - 1]?.role === "user", "Le dernier message doit être une question")
  ),
});

export type AiChatRequest = z.infer<typeof aiChatRequestSchema>;

/** Message tel que l'interface le garde : `excluded` = affiché mais jamais renvoyé. */
export type ClientChatMessage = { role: "user" | "assistant"; content: string; excluded?: boolean };

/**
 * Historique à envoyer depuis l'interface (A262) : sans les questions refusées ni
 * les messages d'erreur (`excluded`), sans ancienne question trop longue.
 */
export function chatMessagesToSend(history: readonly ClientChatMessage[]): Array<{ role: "user" | "assistant"; content: string }> {
  const kept = dropOversizedQuestions(history.filter((m) => !m.excluded)).map(({ role, content }) => ({ role, content }));
  // Même réduction que le serveur (A262 bis) : la requête reste petite.
  return trimHistory(kept) as Array<{ role: "user" | "assistant"; content: string }>;
}

/**
 * Vrai si, à la prochaine question, des échanges anciens ne seront plus
 * transmis à l'assistant (A262 bis) : l'écran le signale.
 */
export function olderChatMessagesIgnored(history: readonly ClientChatMessage[]): boolean {
  const kept = history.filter((m) => !m.excluded);
  if (kept.length === 0) return false;
  const next = dropOversizedQuestions([...kept, { role: "user" as const, content: "?" }]);
  return chatMessagesToSend(next).length < next.length;
}

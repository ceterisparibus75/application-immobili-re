import { z } from "zod";

/**
 * Bornes des conversations envoyées à l'IA (assistant, chat sur document) :
 * chaque requête renvoie tout l'historique, son coût croît avec sa taille.
 *
 * - la question posée (dernier message) est limitée à 4 000 caractères (refus au-delà) ;
 * - l'historique est réduit côté serveur : 20 derniers messages au plus,
 *   réponses de l'assistant tronquées, et les plus anciens retirés tant que
 *   le total dépasse 24 000 caractères. La conversation continue sans erreur.
 */
export const AI_CHAT_MAX_MESSAGES = 20;
export const AI_CHAT_MAX_MESSAGE_LENGTH = 4000;
export const AI_CHAT_MAX_TOTAL_LENGTH = 24_000;
/** Au-delà, la requête est refusée sans analyse (charge utile anormale). */
const AI_CHAT_MAX_RAW_MESSAGES = 200;

type RawMessage = { role?: unknown; content?: unknown };

function trimHistory(value: unknown): unknown {
  if (!Array.isArray(value) || value.length > AI_CHAT_MAX_RAW_MESSAGES) return value;
  const messages = (value as RawMessage[]).slice(-AI_CHAT_MAX_MESSAGES).map((message, index, list) => {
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

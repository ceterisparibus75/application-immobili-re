import { describe, expect, it } from "vitest";
import {
  AI_CHAT_MAX_MESSAGES,
  AI_CHAT_MAX_MESSAGE_LENGTH,
  AI_CHAT_MAX_TOTAL_LENGTH,
  aiChatRequestSchema,
  chatMessagesToSend,
  olderChatMessagesIgnored,
  type ClientChatMessage,
} from "./ai-chat-input";

const user = (content: string) => ({ role: "user" as const, content });
const assistant = (content: string) => ({ role: "assistant" as const, content });

describe("aiChatRequestSchema", () => {
  it("accepte une question simple", () => {
    const parsed = aiChatRequestSchema.safeParse({ messages: [user("Bonjour")] });
    expect(parsed.success).toBe(true);
  });

  it("refuse une question trop longue", () => {
    const parsed = aiChatRequestSchema.safeParse({ messages: [user("x".repeat(AI_CHAT_MAX_MESSAGE_LENGTH + 1))] });
    expect(parsed.success).toBe(false);
  });

  it("ne garde que les derniers messages et commence par l'utilisateur", () => {
    const messages = Array.from({ length: 41 }, (_, i) => (i % 2 === 0 ? user(`q${i}`) : assistant(`r${i}`)));
    const parsed = aiChatRequestSchema.parse({ messages });
    expect(parsed.messages.length).toBeLessThanOrEqual(AI_CHAT_MAX_MESSAGES);
    expect(parsed.messages[0].role).toBe("user");
    expect(parsed.messages.at(-1)?.content).toBe("q40");
  });

  it("tronque les longues réponses et borne la taille totale de l'historique", () => {
    const messages = [];
    for (let i = 0; i < 9; i++) messages.push(user("q".repeat(3000)), assistant("r".repeat(20_000)));
    messages.push(user("dernière question"));
    const parsed = aiChatRequestSchema.parse({ messages });
    const total = parsed.messages.reduce((sum, m) => sum + m.content.length, 0);
    expect(total).toBeLessThanOrEqual(AI_CHAT_MAX_TOTAL_LENGTH);
    expect(parsed.messages.every((m) => m.content.length <= AI_CHAT_MAX_MESSAGE_LENGTH)).toBe(true);
    expect(parsed.messages.at(-1)?.content).toBe("dernière question");
  });

  it("refuse une charge utile anormale, un rôle inconnu ou une conversation finissant par l'assistant", () => {
    expect(aiChatRequestSchema.safeParse({ messages: [{ role: "system", content: "x" }] }).success).toBe(false);
    expect(aiChatRequestSchema.safeParse({ messages: [user("a"), assistant("b")] }).success).toBe(false);
    expect(aiChatRequestSchema.safeParse({ messages: [] }).success).toBe(false);
  });

  it("A262 : une ancienne question trop longue (et la réponse qui la suit) est écartée, la conversation continue", () => {
    const parsed = aiChatRequestSchema.safeParse({
      messages: [
        user("x".repeat(AI_CHAT_MAX_MESSAGE_LENGTH + 1)),
        assistant("Message trop long (4000 caractères au maximum)"),
        user("Bonjour"),
      ],
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.messages).toEqual([user("Bonjour")]);
  });

  it("A262 bis — 101e échange : la question est acceptée, seuls les derniers échanges sont transmis", () => {
    const messages = [];
    for (let i = 1; i <= 100; i++) messages.push(user(`question ${i}`), assistant(`réponse ${i}`));
    messages.push(user("question 101"));
    const parsed = aiChatRequestSchema.safeParse({ messages });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.messages.length).toBeLessThanOrEqual(AI_CHAT_MAX_MESSAGES);
    expect(parsed.data.messages[0].role).toBe("user");
    expect(parsed.data.messages.at(-1)).toEqual(user("question 101"));
  });

  it("A262 bis — charge utile démesurée : tronquée aux derniers messages au lieu d'être refusée", () => {
    const messages = [...Array(10_000).fill(user("a".repeat(4000))), user("dernière")];
    const parsed = aiChatRequestSchema.safeParse({ messages });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const total = parsed.data.messages.reduce((sum, m) => sum + m.content.length, 0);
    expect(total).toBeLessThanOrEqual(AI_CHAT_MAX_TOTAL_LENGTH);
    expect(parsed.data.messages.at(-1)).toEqual(user("dernière"));
  });

  it("A262 : la question posée reste refusée si elle dépasse la limite", () => {
    const parsed = aiChatRequestSchema.safeParse({
      messages: [user("Bonjour"), assistant("Bonjour !"), user("x".repeat(AI_CHAT_MAX_MESSAGE_LENGTH + 1))],
    });
    expect(parsed.success).toBe(false);
  });
});

describe("chatMessagesToSend (A262, côté client)", () => {
  it("A262 bis — longue conversation : seuls les derniers échanges sont envoyés et l'écran le signale", () => {
    const history: ClientChatMessage[] = [];
    for (let i = 1; i <= 100; i++) history.push({ role: "user", content: `question ${i}` }, { role: "assistant", content: `réponse ${i}` });
    expect(olderChatMessagesIgnored(history)).toBe(true);
    history.push({ role: "user", content: "question 101" });
    const sent = chatMessagesToSend(history);
    expect(sent.length).toBeLessThanOrEqual(AI_CHAT_MAX_MESSAGES);
    expect(sent[0].role).toBe("user");
    expect(sent.at(-1)).toEqual(user("question 101"));
    expect(aiChatRequestSchema.safeParse({ messages: sent }).success).toBe(true);
    expect(olderChatMessagesIgnored([{ role: "user", content: "Bonjour" }, { role: "assistant", content: "Bonjour !" }])).toBe(false);
  });

  it("n'envoie ni les messages refusés ni les messages d'erreur", () => {
    const sent = chatMessagesToSend([
      { role: "user", content: "trop long", excluded: true },
      { role: "assistant", content: "Message trop long", excluded: true },
      { role: "user", content: "Bonjour" },
      { role: "assistant", content: "Bonjour !" },
      { role: "user", content: "Et ensuite ?" },
    ]);
    expect(sent).toEqual([user("Bonjour"), assistant("Bonjour !"), user("Et ensuite ?")]);
  });

  it("écarte une ancienne question trop longue et la réponse qui la suit", () => {
    const sent = chatMessagesToSend([
      { role: "user", content: "x".repeat(AI_CHAT_MAX_MESSAGE_LENGTH + 1) },
      { role: "assistant", content: "réponse" },
      { role: "user", content: "Bonjour" },
    ]);
    expect(sent).toEqual([user("Bonjour")]);
  });
});

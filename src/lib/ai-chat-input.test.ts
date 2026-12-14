import { describe, expect, it } from "vitest";
import {
  AI_CHAT_MAX_MESSAGES,
  AI_CHAT_MAX_MESSAGE_LENGTH,
  AI_CHAT_MAX_TOTAL_LENGTH,
  aiChatRequestSchema,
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
    expect(aiChatRequestSchema.safeParse({ messages: Array(201).fill(user("a")) }).success).toBe(false);
    expect(aiChatRequestSchema.safeParse({ messages: [{ role: "system", content: "x" }] }).success).toBe(false);
    expect(aiChatRequestSchema.safeParse({ messages: [user("a"), assistant("b")] }).success).toBe(false);
    expect(aiChatRequestSchema.safeParse({ messages: [] }).success).toBe(false);
  });
});

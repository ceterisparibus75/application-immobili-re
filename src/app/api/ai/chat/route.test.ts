// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  aiQuotaResponse: vi.fn(),
  chatWithAssistant: vi.fn(),
  buildChatContext: vi.fn(),
}));
vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext: mocks.context }));
vi.mock("@/lib/ai-quota", () => ({ aiQuotaResponse: mocks.aiQuotaResponse }));
vi.mock("@/lib/ai-chatbot", () => ({ chatWithAssistant: mocks.chatWithAssistant }));
vi.mock("@/lib/ai-chat-context", () => ({ buildChatContext: mocks.buildChatContext }));

import { POST } from "./route";

function chatRequest(body: unknown) {
  return new Request("http://localhost/api/ai/chat", { method: "POST", body: JSON.stringify(body) }) as never;
}

describe("POST /api/ai/chat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.context.mockResolvedValue({ societyId: "soc-1", userId: "u-1" });
    mocks.aiQuotaResponse.mockResolvedValue(null);
    mocks.chatWithAssistant.mockResolvedValue("Réponse");
    prismaMock.society.findUnique.mockResolvedValue({ name: "SCI" } as never);
    prismaMock.user.findUnique.mockResolvedValue({ name: "Max" } as never);
    prismaMock.building.findMany.mockResolvedValue([]);
    mocks.buildChatContext.mockResolvedValue({ societyName: "SCI", userName: "Max", scope: { buildings: [] } });
  });

  it("répond et décompte une opération IA de la société", async () => {
    const res = await POST(chatRequest({ messages: [{ role: "user", content: "Bonjour" }] }));
    expect(res.status).toBe(200);
    expect(mocks.aiQuotaResponse).toHaveBeenCalledWith("soc-1");
  });

  it("renvoie 429 sans appeler l'IA quand le quota mensuel est atteint", async () => {
    mocks.aiQuotaResponse.mockResolvedValue(NextResponse.json({ error: "Quota mensuel…" }, { status: 429 }));
    const res = await POST(chatRequest({ messages: [{ role: "user", content: "Bonjour" }] }));
    expect(res.status).toBe(429);
    expect(mocks.chatWithAssistant).not.toHaveBeenCalled();
  });

  it("refuse une question trop longue avant tout décompte", async () => {
    const res = await POST(chatRequest({ messages: [{ role: "user", content: "x".repeat(4001) }] }));
    expect(res.status).toBe(400);
    expect(mocks.aiQuotaResponse).not.toHaveBeenCalled();
  });

  it("A261 : transmet le contexte construit pour la société active", async () => {
    await POST(chatRequest({ messages: [{ role: "user", content: "Bonjour" }] }));
    expect(mocks.buildChatContext).toHaveBeenCalledWith({ societyId: "soc-1", userId: "u-1" });
    expect(mocks.chatWithAssistant).toHaveBeenCalledWith(
      [{ role: "user", content: "Bonjour" }],
      { societyName: "SCI", userName: "Max", scope: { buildings: [] } },
    );
  });

  it("A262 : une ancienne question trop longue n'empêche plus la suivante", async () => {
    const res = await POST(chatRequest({
      messages: [
        { role: "user", content: "x".repeat(4001) },
        { role: "assistant", content: "Message trop long" },
        { role: "user", content: "Bonjour" },
      ],
    }));
    expect(res.status).toBe(200);
    expect(mocks.chatWithAssistant).toHaveBeenCalledWith([{ role: "user", content: "Bonjour" }], expect.anything());
  });

  it("A262 bis — au 101e échange, la question est traitée (plus de refus « Conversation trop longue »)", async () => {
    const messages = [];
    for (let i = 1; i <= 100; i++) messages.push({ role: "user", content: `question ${i}` }, { role: "assistant", content: `réponse ${i}` });
    messages.push({ role: "user", content: "question 101" });
    const res = await POST(chatRequest({ messages }));
    expect(res.status).toBe(200);
    const sent = mocks.chatWithAssistant.mock.calls.at(-1)?.[0] as Array<{ role: string; content: string }>;
    expect(sent.length).toBeLessThanOrEqual(20);
    expect(sent.at(-1)).toEqual({ role: "user", content: "question 101" });
  });
});

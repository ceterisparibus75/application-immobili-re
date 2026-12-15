// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireActiveSocietyRouteContext, createClient, Anthropic } = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
  createClient: vi.fn(),
  Anthropic: vi.fn(),
}));

vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@supabase/supabase-js", () => ({ createClient }));
vi.mock("@anthropic-ai/sdk", () => ({ default: Anthropic }));
vi.mock("@/lib/ai-quota", () => ({ aiQuotaResponse: async () => null }));

import { POST } from "./route";

describe("POST /api/charges/analyze-pdf", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.ANTHROPIC_API_KEY;
    requireActiveSocietyRouteContext.mockResolvedValue({
      societyId: "soc-1",
      userId: "user-1",
      role: "GESTIONNAIRE",
    });
  });

  it("échoue proprement si l'analyse IA n'est pas configurée", async () => {
    const response = await POST(
      new Request("http://localhost/api/charges/analyze-pdf", { method: "POST" }) as never
    );
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.error).toBe("Analyse IA non configurée");
    expect(createClient).not.toHaveBeenCalled();
    expect(Anthropic).not.toHaveBeenCalled();
  });

  it.each([
    "documents/soc-2/general/bail.pdf",
    "temp/user-2/acte.pdf",
    "temp/user-1/../user-2/acte.pdf",
    "logos/soc-1/logo.png",
  ])("refuse de lire (et supprimer) un storagePath hors des fichiers temporaires de l'appelant : %s", async (storagePath) => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";

    const response = await POST(
      new Request("http://localhost/api/charges/analyze-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storagePath }),
      }) as never
    );

    expect(response.status).toBe(403);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("appel Claude : client sans essais du SDK, surcharge (529) réessayée par withRetry", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    let calls = 0;
    Anthropic.mockImplementation(function () {
      return {
        messages: {
          create: async () => {
            calls++;
            if (calls === 1) throw Object.assign(new Error("Overloaded"), { status: 529 });
            return { content: [{ type: "text", text: '{"description":"Assurance PNO","amount":120}' }] };
          },
        },
      };
    });
    const formData = new FormData();
    formData.set("file", new File([Buffer.from("%PDF-1.7")], "facture.pdf", { type: "application/pdf" }));

    const response = await POST(
      new Request("http://localhost/api/charges/analyze-pdf", { method: "POST", body: formData }) as never
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { description: "Assurance PNO", amount: 120 } });
    expect(Anthropic).toHaveBeenCalledWith(expect.objectContaining({ maxRetries: 0 }));
    expect(calls).toBe(2);
  });

  it("appel Claude : erreur définitive (400) jamais réessayée", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    let calls = 0;
    Anthropic.mockImplementation(function () {
      return {
        messages: {
          create: async () => {
            calls++;
            throw Object.assign(new Error("invalid pdf"), { status: 400 });
          },
        },
      };
    });
    const formData = new FormData();
    formData.set("file", new File([Buffer.from("%PDF-1.7")], "facture.pdf", { type: "application/pdf" }));

    const response = await POST(
      new Request("http://localhost/api/charges/analyze-pdf", { method: "POST", body: formData }) as never
    );

    expect(response.status).toBe(500);
    expect(calls).toBe(1);
  });
});

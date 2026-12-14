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
vi.mock("@/lib/prisma", () => ({ prisma: { building: { findMany: vi.fn() }, lot: { findMany: vi.fn() } } }));

import { POST } from "./route";

describe("POST /api/buildings/analyze-pdf", () => {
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
      new Request("http://localhost/api/buildings/analyze-pdf", { method: "POST" }) as never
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
      new Request("http://localhost/api/buildings/analyze-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storagePath }),
      }) as never
    );

    expect(response.status).toBe(403);
    expect(createClient).not.toHaveBeenCalled();
  });
});

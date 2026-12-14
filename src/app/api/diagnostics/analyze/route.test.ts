// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requireActiveSocietyRouteContext, createClient, Anthropic } = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
  createClient: vi.fn(),
  Anthropic: vi.fn(),
}));

vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@supabase/supabase-js", () => ({ createClient }));
vi.mock("@anthropic-ai/sdk", () => ({ default: Anthropic }));

import { POST } from "./route";

describe("POST /api/diagnostics/analyze", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.ANTHROPIC_API_KEY = "anthropic-key";
    requireActiveSocietyRouteContext.mockResolvedValue({
      societyId: "soc-1",
      userId: "user-1",
      role: "GESTIONNAIRE",
    });
  });

  it("échoue proprement si le stockage Supabase n'est pas configuré", async () => {
    const response = await POST(
      new Request("http://localhost/api/diagnostics/analyze", { method: "POST" }) as never
    );
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.error).toBe("Stockage non configuré");
    expect(createClient).not.toHaveBeenCalled();
    expect(Anthropic).not.toHaveBeenCalled();
  });

  it("refuse de mettre à jour un diagnostic d'une autre société", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
    prismaMock.diagnostic.findFirst.mockResolvedValue(null);
    const upload = vi.fn();
    createClient.mockReturnValue({ storage: { from: vi.fn(() => ({ upload })) } });

    const form = new FormData();
    form.append("file", new File([new TextEncoder().encode("%PDF-1.7")], "dpe.pdf", { type: "application/pdf" }));
    form.append("diagnosticId", "diag-autre-societe");

    const response = await POST(
      new Request("http://localhost/api/diagnostics/analyze", { method: "POST", body: form }) as never
    );

    expect(response.status).toBe(404);
    expect(prismaMock.diagnostic.findFirst).toHaveBeenCalledWith({
      where: { id: "diag-autre-societe", building: { societyId: "soc-1" } },
      select: { id: true },
    });
    expect(upload).not.toHaveBeenCalled();
    expect(prismaMock.diagnostic.update).not.toHaveBeenCalled();
    expect(prismaMock.diagnostic.updateMany).not.toHaveBeenCalled();
  });
});

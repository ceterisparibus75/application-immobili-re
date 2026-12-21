import { beforeEach, describe, expect, it, vi } from "vitest";

const storageMocks = vi.hoisted(() => ({
  download: vi.fn(),
  from: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ storage: { from: storageMocks.from } })),
}));

import { env } from "@/lib/env";
import { loadSocietyLogoDataUrl, resolveLogoStoragePath } from "./society-logo";

describe("resolveLogoStoragePath", () => {
  it("limite le chemin au logo de la société", () => {
    expect(resolveLogoStoragePath("logos/soc-1/logo.png", "soc-1")).toBe("logos/soc-1/logo.png");
    for (const path of ["logos/soc-2/logo.png", "logos/soc-1/../logo.png", "logos/soc-1/%20.png", "/logos/soc-1/logo.png", "https://example.org/logo.png"]) {
      expect(resolveLogoStoragePath(path, "soc-1")).toBeNull();
    }
  });
});

describe("loadSocietyLogoDataUrl", () => {
  beforeEach(() => {
    storageMocks.from.mockReturnValue({ download: storageMocks.download });
    (env as Record<string, unknown>).NEXT_PUBLIC_SUPABASE_URL = "https://x.supabase.co";
    (env as Record<string, unknown>).SUPABASE_SERVICE_ROLE_KEY = "service-key";
  });

  it("sans logo : null sans appel Storage", async () => {
    expect(await loadSocietyLogoDataUrl(null, "soc-1")).toBeNull();
    expect(storageMocks.from).not.toHaveBeenCalled();
  });

  it("renvoie une data URL PNG", async () => {
    storageMocks.download.mockResolvedValue({ data: new Blob([new Uint8Array([1, 2, 3])]), error: null });
    expect(await loadSocietyLogoDataUrl("logos/soc-1/logo.png", "soc-1")).toBe("data:image/png;base64,AQID");
  });

  it("erreur Storage : null (non bloquant)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    storageMocks.download.mockResolvedValue({ data: null, error: { message: "not found" } });
    expect(await loadSocietyLogoDataUrl("logos/soc-1/logo.jpg", "soc-1")).toBeNull();
  });
});

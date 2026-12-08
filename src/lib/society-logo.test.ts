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
  it("chemin relatif conservé, slash initial retiré", () => {
    expect(resolveLogoStoragePath("logos/soc-1/logo.png")).toBe("logos/soc-1/logo.png");
    expect(resolveLogoStoragePath("/logos/soc-1/logo.png")).toBe("logos/soc-1/logo.png");
  });

  it("URL Supabase signée ou publique → chemin dans le bucket", () => {
    expect(
      resolveLogoStoragePath("https://x.supabase.co/storage/v1/object/sign/documents/logos/soc-1/logo.png?token=abc"),
    ).toBe("logos/soc-1/logo.png");
    expect(resolveLogoStoragePath("https://x.supabase.co/storage/v1/object/public/documents/logos/a.jpg")).toBe("logos/a.jpg");
    expect(resolveLogoStoragePath("https://example.com/logo.png")).toBeNull();
  });

  it("refuse la traversée de répertoire (y compris encodée)", () => {
    expect(resolveLogoStoragePath("../secret.png")).toBeNull();
    expect(resolveLogoStoragePath("%2E%2E%2Fsecret.png")).toBeNull();
  });
});

describe("loadSocietyLogoDataUrl", () => {
  beforeEach(() => {
    storageMocks.from.mockReturnValue({ download: storageMocks.download });
    (env as Record<string, unknown>).NEXT_PUBLIC_SUPABASE_URL = "https://x.supabase.co";
    (env as Record<string, unknown>).SUPABASE_SERVICE_ROLE_KEY = "service-key";
  });

  it("sans logo : null sans appel Storage", async () => {
    expect(await loadSocietyLogoDataUrl(null)).toBeNull();
    expect(storageMocks.from).not.toHaveBeenCalled();
  });

  it("renvoie une data URL PNG", async () => {
    storageMocks.download.mockResolvedValue({ data: new Blob([new Uint8Array([1, 2, 3])]), error: null });
    expect(await loadSocietyLogoDataUrl("logos/soc-1/logo.png")).toBe("data:image/png;base64,AQID");
  });

  it("erreur Storage : null (non bloquant)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    storageMocks.download.mockResolvedValue({ data: null, error: { message: "not found" } });
    expect(await loadSocietyLogoDataUrl("logos/soc-1/logo.jpg")).toBeNull();
  });
});

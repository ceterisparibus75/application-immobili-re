import { describe, it, expect, vi } from "vitest"

vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-key",
    SUPABASE_STORAGE_BUCKET: "documents",
  },
}))

const download = vi.hoisted(() => vi.fn())
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ storage: { from: vi.fn(() => ({ download })) } })),
}))

import {
  downloadSocietyStorageFile,
  extractSocietyStoragePath,
  isSocietyStoragePath,
  storageViewUrl,
  documentLink,
} from "./society-storage"

const SID = "soc-1"

it("conserve les pièces historiques sans transmettre le jeton", () => {
  const legacy = "https://proj.supabase.co/storage/v1/object/sign/documents/leases/soc-1/a.pdf?token=test"
  expect(documentLink(SID, null, legacy)).toBe(storageViewUrl("leases/soc-1/a.pdf"))
  expect(documentLink("soc-2", null, legacy)).toBe("")
  expect(documentLink(SID, null, "/demo/documents/Mon%20bail.pdf")).toBe("/demo/documents/Mon%20bail.pdf")
  expect(documentLink(SID, null, "/demo/documents/..")).toBe("")
})

describe("extractSocietyStoragePath", () => {
  it.each([
    ["chemin brut", "documents/soc-1/crg/a.pdf", "documents/soc-1/crg/a.pdf"],
    ["URL signée du projet", "https://proj.supabase.co/storage/v1/object/sign/documents/leases/soc-1/1_bail.pdf?token=t", "leases/soc-1/1_bail.pdf"],
    ["URL d'upload signée", "https://proj.supabase.co/storage/v1/object/upload/sign/documents/documents/soc-1/a.pdf?token=t", "documents/soc-1/a.pdf"],
    ["URL directe du bucket", "https://proj.supabase.co/storage/v1/object/documents/documents/soc-1/a.pdf?token=t", "documents/soc-1/a.pdf"],
    ["URL /api/storage/view relative", `/api/storage/view?path=${encodeURIComponent("documents/soc-1/a.pdf")}`, "documents/soc-1/a.pdf"],
  ])("accepte %s", (_label, raw, expected) => {
    expect(extractSocietyStoragePath(raw, SID)).toBe(expected)
  })

  it.each([
    ["vide", ""],
    ["hôte arbitraire", "https://evil.test/documents/soc-1/a.pdf"],
    ["métadonnées cloud", "http://169.254.169.254/latest/meta-data/"],
    ["autre projet Supabase", "https://other.supabase.co/storage/v1/object/sign/documents/documents/soc-1/a.pdf"],
    ["autre bucket", "https://proj.supabase.co/storage/v1/object/sign/autre/documents/soc-1/a.pdf"],
    ["autre société", "documents/soc-2/a.pdf"],
    ["préfixe de société partiel", "documents/soc-10/a.pdf"],
    ["traversée", "documents/soc-1/../soc-2/a.pdf"],
    ["traversée encodée", "documents/soc-1/%2e%2e/soc-2/a.pdf"],
    ["traversée triplement encodée", "documents/soc-1/%25252e%25252e/soc-2/a.pdf"],
    ["traversée avec encodage invalide", "documents/soc-1/%zz/%2e%2e/%2e%2e/documents/soc-2/a.pdf"],
    ["dossier inconnu", "secret/soc-1/a.pdf"],
    ["dossier temp", "temp/soc-1/a.pdf"],
    ["dossier de société sans fichier", "documents/soc-1"],
    ["schéma file", "file:///etc/passwd"],
    ["URL protocole-relative", "//evil.test/documents/soc-1/a.pdf"],
  ])("refuse %s", (_label, raw) => {
    expect(extractSocietyStoragePath(raw, SID)).toBeNull()
  })
})

describe("isSocietyStoragePath / storageViewUrl", () => {
  it("valide le préfixe exact", () => {
    expect(isSocietyStoragePath("leases/soc-1/a.pdf", SID)).toBe(true)
    expect(isSocietyStoragePath("leases/soc-1/../x.pdf", SID)).toBe(false)
    // Décodage impossible (%zz) : le chemin ne doit pas pour autant passer avec %2e%2e.
    expect(isSocietyStoragePath("leases/soc-1/%zz/%2e%2e/%2e%2e/leases/soc-2/x.pdf", SID)).toBe(false)
    expect(isSocietyStoragePath("leases/soc-1/%25252e%25252e/x.pdf", SID)).toBe(false)
    expect(storageViewUrl("documents/soc-1/a b.pdf")).toBe("/api/storage/view?path=documents%2Fsoc-1%2Fa%20b.pdf")
  })
})

describe("downloadSocietyStorageFile", () => {
  it("refuse un chemin hors société sans appeler le stockage", async () => {
    download.mockClear()
    expect(await downloadSocietyStorageFile("documents/soc-2/a.pdf", SID)).toBeNull()
    expect(download).not.toHaveBeenCalled()
  })

  it("télécharge le fichier de la société", async () => {
    download.mockResolvedValue({ data: new Blob(["abc"], { type: "application/pdf" }), error: null })
    const file = await downloadSocietyStorageFile("documents/soc-1/a.pdf", SID)
    expect(file?.buffer.toString()).toBe("abc")
    expect(file?.contentType).toBe("application/pdf")
    expect(download).toHaveBeenCalledWith("documents/soc-1/a.pdf")
  })

  it("retourne null si le fichier est absent", async () => {
    download.mockResolvedValue({ data: null, error: { message: "not found" } })
    expect(await downloadSocietyStorageFile("documents/soc-1/a.pdf", SID)).toBeNull()
  })
})

import { test, expect } from "@playwright/test"
import { SignJWT } from "jose"

/**
 * Portail locataire — contrôles d'accès exécutables sans base de données (CI).
 *
 * Le parcours complet (connexion par code, tableau de bord, factures, quittances,
 * documents, chronologie, dépôt, cloisonnement entre deux locataires) a été joué le
 * 16/12/2026 sur une base PostgreSQL locale jetable avec un jeu d'essai fictif ; il
 * exige une base et n'est pas rejoué ici. Ces tests vérifient ce qui ne dépend pas
 * de la base : aucune page ni route du portail sans session, aucun jeton portail
 * contrefait accepté, aucune route de gestionnaire ouverte par un cookie du portail.
 */

const PORTAL_API_ROUTES = [
  "/api/portal/timeline",
  "/api/portal/documents",
  "/api/portal/invoices/facture-quelconque/pdf",
  "/api/portal/documents/document-quelconque/file",
  "/api/portal/leases/bail-quelconque/file",
  "/api/portal/quittances/archive",
  "/api/portal/insurance-file",
]

/** Jeton au format du portail, signé avec une clé qui n'est pas celle du serveur. */
async function forgedPortalToken(): Promise<string> {
  return new SignJWT({ tenantId: "locataire-quelconque", email: "locataire@example.com" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setIssuer("portal")
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode("cle-contrefaite-qui-n-est-pas-celle-du-serveur"))
}

test.describe("Portail locataire — accès", () => {
  test("la page de connexion demande l'adresse email, puis un code", async ({ page }) => {
    await page.goto("/portal/login")
    await expect(page.getByLabel("Adresse email")).toBeVisible()
    await expect(page.getByRole("button", { name: "Recevoir mon code" })).toBeVisible()
  })

  test("les pages du portail renvoient vers la connexion sans session", async ({ page }) => {
    for (const path of ["/portal/dashboard", "/portal/documents?onglet=factures", "/portal/upload"]) {
      await page.goto(path)
      await expect(page, path).toHaveURL(/\/portal\/login/)
    }
  })

  test("les routes du portail refusent une requête sans session", async ({ request }) => {
    for (const path of PORTAL_API_ROUTES) {
      const response = await request.get(path, { maxRedirects: 0 })
      expect([401, 403], `${path} → ${response.status()}`).toContain(response.status())
      expect((await response.body()).subarray(0, 5).toString()).not.toBe("%PDF-")
    }
    const upload = await request.post("/api/portal/upload-document", { maxRedirects: 0, multipart: { file: { name: "x.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") } } })
    expect([401, 403]).toContain(upload.status())
  })

  test("un jeton du portail contrefait est refusé", async ({ playwright, baseURL }) => {
    const context = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: { cookie: `portal-token=${await forgedPortalToken()}` },
    })
    for (const path of PORTAL_API_ROUTES) {
      const response = await context.get(path, { maxRedirects: 0 })
      expect([401, 403], `${path} → ${response.status()}`).toContain(response.status())
    }
    await context.dispose()
  })

  test("un cookie du portail n'ouvre aucune route de gestionnaire", async ({ playwright, baseURL }) => {
    const context = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: { cookie: `portal-token=${await forgedPortalToken()}` },
    })
    for (const path of ["/api/invoices/facture-quelconque/pdf", "/api/documents", "/api/storage/view?path=invoices%2Fsociete%2Ff.pdf"]) {
      const response = await context.get(path, { maxRedirects: 0 })
      expect([302, 303, 307, 308, 401, 403, 404], `${path} → ${response.status()}`).toContain(response.status())
      expect((await response.body()).subarray(0, 5).toString()).not.toBe("%PDF-")
    }
    const dashboard = await context.get("/dashboard", { maxRedirects: 0 })
    expect([302, 303, 307, 308]).toContain(dashboard.status())
    expect(dashboard.headers()["location"] ?? "").toMatch(/login/)
    await context.dispose()
  })
})

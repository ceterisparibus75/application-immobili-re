import { TOTP, Secret } from "otpauth"
import { expect, type Locator, type Page, test } from "@playwright/test"

/**
 * Parcours métier destructifs (A285, 16/12/2026) : ils créent un immeuble, un lot, un
 * locataire et un bail, génèrent l'appel de loyer par /facturation/generer, valident le
 * brouillon, puis encaissent l'appel et contrôlent la quittance de CETTE facture.
 *
 * Deux cibles possibles :
 * - préproduction : E2E_BASE_URL désigne l'environnement ensemencé (pas de serveur local) ;
 * - poste local : E2E_BASE_URL absent, Playwright compile et démarre l'application contre
 *   DATABASE_URL, qui doit alors désigner une base PostgreSQL locale ensemencée
 *   (`npm run db:seed`). Une base distante est refusée.
 * Dans les deux cas : E2E_RUN_BUSINESS_FLOWS=1, E2E_EMAIL et E2E_PASSWORD.
 */
const shouldRunBusinessFlows = process.env.E2E_RUN_BUSINESS_FLOWS === "1"
const e2eBaseUrl = process.env.E2E_BASE_URL || ""
const e2eEmail = process.env.E2E_EMAIL || ""
const e2ePassword = process.env.E2E_PASSWORD || ""

if (shouldRunBusinessFlows) {
  if (!e2eEmail || !e2ePassword) {
    throw new Error("Parcours métier : E2E_EMAIL et E2E_PASSWORD sont obligatoires (compte ensemencé).")
  }
  if (!e2eBaseUrl) {
    const databaseUrl = process.env.DATABASE_URL || ""
    const host = databaseUrl ? new URL(databaseUrl).hostname : ""
    if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) {
      throw new Error(
        "Parcours métier en local : DATABASE_URL doit désigner une base PostgreSQL locale ensemencée " +
          "(localhost). Pour une préproduction, renseignez E2E_BASE_URL."
      )
    }
  }
}

test.skip(
  !shouldRunBusinessFlows,
  "E2E_RUN_BUSINESS_FLOWS=1 active les parcours métier destructifs (préproduction ou base locale)."
)

function resourceIdFromUrl(url: string, segment: string) {
  const match = new RegExp(`/${segment}/([^/?#]+)`).exec(new URL(url).pathname)
  expect(match?.[1], `L'adresse devrait contenir /${segment}/:id`).toBeTruthy()
  return match![1]
}

/** Date du jour à Paris (AAAA-MM-JJ), comme les valeurs par défaut de l'application. */
function todayISO() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date())
}

/** Montant affiché « 1 800,00 € » ou « 1 800 € » → nombre. */
function parseEuros(text: string): number {
  const match = text.match(/(-?[\d\s  ]+(?:,\d{1,2})?)\s*€/)
  expect(match, `Montant introuvable dans : ${text}`).toBeTruthy()
  return parseFloat(match![1].replace(/[\s  ]/g, "").replace(",", "."))
}

function guideAccueil(page: Page): Locator {
  return page.getByRole("dialog", { name: "Bienvenue sur MyGestia" })
}

/**
 * Guide d'accueil : il s'ouvre en fenêtre modale pour toute société où il n'a pas été
 * fermé (nouveau navigateur = nouveau profil) et intercepte alors les clics. On le ferme
 * explicitement après la connexion ; le gestionnaire reste en filet de sécurité s'il
 * réapparaît (changement de société active).
 */
async function fermerGuideAccueil(page: Page) {
  const guide = guideAccueil(page)
  if (new URL(page.url()).pathname !== "/dashboard") await page.goto("/dashboard")
  // Le guide dépend du stockage local : il n'apparaît qu'après l'hydratation.
  const visible = await guide.waitFor({ state: "visible", timeout: 5_000 }).then(
    () => true,
    () => false
  )
  if (visible) {
    await guide.getByRole("button", { name: "Passer le guide" }).click()
    await expect(guide).toBeHidden()
  }
  // Installer le filet de sécurité après le clic initial pour ne pas intercepter ce même clic.
  await page.addLocatorHandler(guide, async () => {
    await guide.getByRole("button", { name: "Passer le guide" }).click()
    await expect(guide).toBeHidden()
  })
}

let previousStep = -1

async function signIn(page: Page, baseURL: string) {
  await page.goto("/login")
  await expect(page.getByLabel("Adresse email")).toBeVisible()
  await page.locator("#email").fill(e2eEmail)
  await page.locator("#password").fill(e2ePassword)
  await page.getByRole("button", { name: /se connecter/i }).click()
  if (process.env.E2E_LOCAL_TOTP_SECRET) {
    const origin = new URL(baseURL)
    if (!["localhost", "127.0.0.1"].includes(origin.hostname)) throw new Error("Compte de test MFA réservé au serveur local")
    await page.waitForURL(url => url.origin === origin.origin && url.pathname === "/login/two-factor")
    // Deux connexions rapprochées ne peuvent pas réutiliser le même code.
    const period = 30_000
    if (Math.floor(Date.now() / period) === previousStep) {
      await new Promise(resolve => setTimeout(resolve, period - Date.now() % period + 250))
    }
    const totp = new TOTP({ secret: Secret.fromBase32(process.env.E2E_LOCAL_TOTP_SECRET) })
    const now = Date.now()
    previousStep = Math.floor(now / period)
    await page.locator("#code").fill(totp.generate({ timestamp: now }))
    await page.getByRole("button", { name: "Vérifier" }).click()
  }
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 })
  // Les cookies de session sont liés à l'origine : 127.0.0.1 et localhost ne se valent pas.
  expect(
    new URL(page.url()).origin,
    "L'application a redirigé vers une autre origine que l'adresse testée (vérifier AUTH_URL)"
  ).toBe(new URL(baseURL).origin)
  await page.waitForURL(url => url.pathname === "/dashboard" || url.pathname === "/proprietaire", { waitUntil: "load" })
  await expect(page.locator("#main-content h1").first()).toBeVisible()
  await fermerGuideAccueil(page)
}

/**
 * Exercice comptable : la validation passe l'écriture de vente et le paiement celle
 * d'encaissement ; il faut un exercice ouvert couvrant la date du jour. On le crée s'il
 * manque (année civile), on échoue clairement s'il est clôturé.
 */
async function ensureOpenFiscalYear(page: Page) {
  const year = todayISO().slice(0, 4)

  // Plusieurs actions partagent cette URL. Une réponse interrompue après les
  // en-têtes ne garantit pas la fin de la lecture de la liste.
  const loaded = page.waitForEvent("requestfinished",
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/comptabilite/cloture"
  )
  await page.goto("/comptabilite/cloture")
  await expect(page.getByRole("heading", { name: "Exercices et Clôture" })).toBeVisible()
  const completed = await loaded
  expect((await completed.response())?.ok()).toBe(true)
  await expect(page.getByRole("cell", { name: /^(?:[0-9]{4}|Aucun exercice créé)$/ }).first()).toBeVisible()

  const yearRow = page.getByRole("row").filter({ has: page.getByRole("cell", { name: year, exact: true }) })
  // Le premier POST peut précéder la réponse qui remplit le tableau.
  if (process.env.E2E_EXPECT_OPEN_YEAR === "1") {
    await expect(yearRow).toHaveCount(1)
  }
  if ((await yearRow.count()) === 0) {
    await page.getByRole("button", { name: "Nouvel exercice" }).click()
    await expect(page.locator("#fiscal-year")).toHaveValue(year)
    const dates = page.locator('input[type="date"]')
    await dates.nth(0).fill(`${year}-01-01`)
    await dates.nth(1).fill(`${year}-12-31`)
    await page.getByRole("button", { name: "Créer l'exercice" }).click()
    await expect(yearRow).toHaveCount(1, { timeout: 15_000 })
  }
  await expect(yearRow, `L'exercice ${year} doit être ouvert pour valider et encaisser`).toContainText("En cours")
}

async function createBuilding(page: Page, suffix: string) {
  const buildingName = `E2E Immeuble ${suffix}`

  await page.goto("/patrimoine/immeubles/nouveau")
  await expect(page.getByRole("heading", { name: "Nouvel immeuble" })).toBeVisible()
  await expect(page.locator("#name")).toHaveCount(1)
  await page.locator("#name").fill(buildingName)
  await page.locator("#buildingType").selectOption("BUREAU")
  await page.locator("#addressLine1").fill("1 rue des Tests")
  await page.locator("#postalCode").fill("75001")
  await page.locator("#city").fill("Paris")
  await page.locator("#acquisitionDate").fill(todayISO())
  await page.locator("#acquisitionPrice").fill("1000000")
  await page.locator("#totalArea").fill("120")
  await page.getByRole("button", { name: /créer l'immeuble/i }).click()

  await expect(page).toHaveURL(/\/patrimoine\/immeubles\/(?!nouveau$)[^/]+$/, { timeout: 20_000 })
  // Le nom figure aussi dans le fil d'Ariane : on cible le titre de la page.
  await expect(page.getByRole("heading", { level: 1, name: buildingName })).toBeVisible()

  return { id: resourceIdFromUrl(page.url(), "immeubles"), name: buildingName }
}

async function createLot(page: Page, buildingId: string, suffix: string) {
  const lotNumber = `E2E-${suffix}`

  await page.goto(`/patrimoine/immeubles/${buildingId}/lots/nouveau`)
  await expect(page.getByRole("heading", { name: "Nouveau lot" })).toBeVisible()
  await expect(page.locator("#number")).toHaveCount(1)
  await page.locator("#number").fill(lotNumber)
  await page.locator("#lotType").selectOption("BUREAUX")
  await page.locator("#floor").fill("RDC")
  await page.locator("#area").fill("45")
  await page.locator("#marketRentValue").fill("1500")
  await page.getByRole("button", { name: /créer le lot/i }).click()

  await expect(page).toHaveURL(/\/patrimoine\/immeubles\/[^/]+\/lots\/(?!nouveau$)[^/]+$/, { timeout: 20_000 })
  await expect(page.getByRole("heading", { level: 1, name: `Lot ${lotNumber}` })).toBeVisible()

  return { id: resourceIdFromUrl(page.url(), "lots"), number: lotNumber }
}

async function createTenant(page: Page, suffix: string) {
  const companyName = `E2E Locataire ${suffix}`
  const tenantEmail = `e2e.locataire.${suffix.toLowerCase()}@example.com`

  await page.goto("/locataires/nouveau")
  await expect(page.getByRole("heading", { name: "Nouveau locataire" })).toBeVisible()
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: /créer le locataire/i }), visible: true })
  await expect(form).toHaveCount(1)
  await form.locator("#companyName").fill(companyName)
  await form.locator("#companyLegalForm").selectOption("SAS")
  await form.locator("#companyAddress").fill("10 avenue Scenario, 75002 Paris")
  await form.locator("#email").fill(tenantEmail)
  await form.getByRole("button", { name: /créer le locataire/i }).click()

  await expect(page).toHaveURL(/\/locataires\/(?!nouveau$)[^/]+$/, { timeout: 20_000 })
  await expect(page.getByRole("heading", { level: 1, name: companyName })).toBeVisible()

  return { id: resourceIdFromUrl(page.url(), "locataires"), name: companyName }
}

async function createLease(page: Page, lotId: string, tenantId: string, tenantName: string) {
  await page.goto(`/baux/nouveau/rapide?lotId=${lotId}&tenantId=${tenantId}`)
  await expect(page.getByRole("heading", { name: "Bail rapide" })).toBeVisible()
  await expect(page.locator(`input[type="checkbox"]:checked`)).toHaveCount(1)
  await expect(page.locator("#tenantId")).toHaveValue(tenantId)
  await page.locator("#leaseType").selectOption("COMMERCIAL_369")
  await page.locator("#destination").selectOption("BUREAU")
  await page.locator("#startDate").fill(todayISO())
  await page.locator("#durationMonths").fill("108")
  await page.locator("#baseRentHT").fill("1500")
  await page.locator("#depositAmount").fill("3000")
  await page.getByRole("button", { name: /créer le bail/i }).click()

  await expect(page).toHaveURL(/\/baux\/(?!nouveau)[^/]+$/, { timeout: 20_000 })
  await expect(page.getByRole("heading", { level: 1, name: tenantName })).toBeVisible()

  return { id: resourceIdFromUrl(page.url(), "baux") }
}

/**
 * Génération de l'appel de loyer par l'écran actuel (/facturation/generer) : on ne
 * sélectionne que le bail du test, on prévisualise puis on confirme. Un brouillon est créé.
 */
async function generateRentCall(page: Page, lotNumber: string) {
  const periodMonth = todayISO().slice(0, 7)

  await page.goto("/facturation/generer")
  await expect(page.getByRole("heading", { name: "Générer les appels de loyers" })).toBeVisible()
  await expect(page.locator("#periodMonth")).toHaveCount(1)
  await page.locator("#periodMonth").fill(periodMonth)

  const leaseRow = page.locator("label").filter({ hasText: `Lot ${lotNumber}` })
  await expect(leaseRow).toHaveCount(1, { timeout: 15_000 })
  await page.getByRole("checkbox", { name: "Tout sélectionner" }).uncheck()
  await leaseRow.getByRole("checkbox").check()

  await page.getByRole("button", { name: "Prévisualiser 1 facture" }).click()
  await expect(page.getByRole("heading", { name: "Prévisualisation" })).toBeVisible({ timeout: 20_000 })
  await page.getByRole("button", { name: "Confirmer — générer 1 facture" }).click()

  await expect(page.getByRole("heading", { name: "Résultat de la génération" })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText("1 brouillon créé", { exact: true })).toBeVisible()
}

/** Lignes de facturation du locataire (onglet « Facturation » de sa fiche) d'un type donné. */
function tenantInvoiceRows(page: Page, type: string) {
  return page.getByRole("row").filter({ has: page.getByRole("cell", { name: type, exact: true }) })
}

/** Le locataire est propre au test : son unique appel de loyer est la facture ciblée. */
async function findRentCallDraft(page: Page, tenantId: string) {
  await page.goto(`/locataires/${tenantId}`)
  await expect(page.getByRole("heading", { level: 3, name: /^Facturation \(\d+\)$/ })).toBeVisible()
  const rentCalls = tenantInvoiceRows(page, "Appel de loyer")
  await expect(rentCalls).toHaveCount(1, { timeout: 15_000 })
  await expect(rentCalls).toContainText("Brouillon")
  const href = await rentCalls.getByRole("link", { name: "Brouillon" }).getAttribute("href")
  expect(href, "Lien vers le brouillon introuvable").toBeTruthy()
  const period = (await rentCalls.getByRole("cell").nth(3).innerText()).trim()
  return { id: resourceIdFromUrl(new URL(href!, page.url()).toString(), "facturation"), period }
}

async function validateDraft(page: Page, invoiceId: string) {
  await page.goto(`/facturation/${invoiceId}`)
  await expect(page.getByText("Brouillon", { exact: true }).first()).toBeVisible()
  await page.getByRole("button", { name: "Valider", exact: true }).click()
  await expect(page.getByText("Validée", { exact: true }).first()).toBeVisible({ timeout: 20_000 })
  const title = page.getByRole("heading", { level: 1 })
  await expect(title).toHaveText(/\S/)
  return { invoiceNumber: (await title.innerText()).trim() }
}

async function recordFullPayment(page: Page, invoiceId: string) {
  await page.goto(`/facturation/${invoiceId}`)
  const balance = page.locator("#main-content").getByText("Reste à payer", { exact: true }).filter({ visible: true })
  const remainingRow = balance.locator("..")
  const remaining = parseEuros(await remainingRow.innerText())
  expect(remaining, "Reste à payer de l'appel de loyer").toBeGreaterThan(0)

  await page.getByRole("button", { name: "Enregistrer un paiement" }).click()
  const form = page.locator("form").filter({ hasText: "Nouveau paiement" })
  await expect(form).toBeVisible()
  const reference = `E2E-PAY-${Date.now()}`
  await form.locator("#amount").fill(remaining.toFixed(2).replace(".", ","))
  await form.locator("#paidAt").fill(todayISO())
  await form.locator("#method").selectOption("Virement")
  await form.locator("#reference").fill(reference)
  await form.getByRole("button", { name: "Valider", exact: true }).click()

  await expect(form).toBeHidden({ timeout: 15_000 })
  await expect(page.getByText("Payée", { exact: true }).first()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText(`Réf: ${reference}`)).toBeVisible()
  await expect(balance).toHaveCount(0)

  return { amount: remaining, reference }
}

/**
 * La quittance est émise après la réponse du paiement : on recharge la fiche du locataire
 * jusqu'à voir LA quittance de la période de l'appel encaissé, puis on contrôle son détail.
 */
async function expectReceiptForInvoice(
  page: Page,
  tenantId: string,
  invoice: { id: string; period: string },
  amount: number
) {
  const receipts = tenantInvoiceRows(page, "Quittance")
  await expect(async () => {
    await page.goto(`/locataires/${tenantId}`)
    await expect(receipts).toHaveCount(1, { timeout: 2_000 })
  }).toPass({ timeout: 45_000, intervals: [1_000, 2_000, 3_000] })
  await expect(receipts.getByRole("cell").nth(3)).toHaveText(invoice.period)

  const href = await receipts.getByRole("link").first().getAttribute("href")
  expect(href, "Lien vers la quittance introuvable").toBeTruthy()
  const receiptId = resourceIdFromUrl(new URL(href!, page.url()).toString(), "facturation")
  expect(receiptId).not.toBe(invoice.id)

  await page.goto(`/facturation/${receiptId}`)
  // L'aperçu peut aussi être rendu hors du contenu principal.
  const detail = page.locator("#main-content")
  await expect(detail.getByText(/^Quittance de loyer —/)).toBeVisible()
  await expect(detail.getByText("Règlement constaté (appel de loyer)")).toBeVisible()
  const settled = await detail.getByText(/^\+ [\d\s  ,]+ €$/).first().innerText()
  expect(parseEuros(settled)).toBeCloseTo(amount, 2)

  // Sur l'appel encaissé, le bouton de rattrapage n'apparaît plus : sa quittance existe.
  await page.goto(`/facturation/${invoice.id}`)
  await expect(detail.getByText("Payée", { exact: true }).first()).toBeVisible()
  await expect(detail.getByRole("button", { name: "Générer la quittance" })).toHaveCount(0)

  return { id: receiptId }
}

async function createLeaseFixture(page: Page, suffix: string) {
  const building = await test.step("créer un immeuble", () => createBuilding(page, suffix))
  const lot = await test.step("créer un lot vacant", () => createLot(page, building.id, suffix))
  const tenant = await test.step("créer un locataire", () => createTenant(page, suffix))
  const lease = await test.step("créer un bail actif", () => createLease(page, lot.id, tenant.id, tenant.name))
  return { building, lot, tenant, lease }
}

test.describe("parcours métier", () => {
  test.setTimeout(180_000)

  test.beforeEach(async ({ page, baseURL }) => {
    await test.step("se connecter et fermer le guide d'accueil", () => signIn(page, baseURL!))
    await test.step("s'assurer d'un exercice comptable ouvert", () => ensureOpenFiscalYear(page))
  })

  test("crée un immeuble, un lot, un locataire, un bail, génère l'appel de loyer et valide le brouillon", async ({
    page,
  }) => {
    const { building, lot, tenant, lease } = await createLeaseFixture(page, `${Date.now()}`)

    await test.step("générer l'appel de loyer du bail", () => generateRentCall(page, lot.number))
    const draft = await test.step("retrouver le brouillon du bail", () => findRentCallDraft(page, tenant.id))
    const validated = await test.step("valider le brouillon", () => validateDraft(page, draft.id))

    expect({ building, lot, tenant, lease, validated }).toMatchObject({
      building: { name: expect.stringContaining("E2E Immeuble") },
      lot: { number: expect.stringContaining("E2E-") },
      tenant: { name: expect.stringContaining("E2E Locataire") },
      lease: { id: expect.any(String) },
      validated: { invoiceNumber: expect.stringMatching(/\S/) },
    })
  })

  test("encaissement complet : appel de loyer validé → paiement total → quittance de cette facture", async ({
    page,
  }) => {
    const { lot, tenant } = await createLeaseFixture(page, `${Date.now()}`)

    await test.step("générer l'appel de loyer du bail", () => generateRentCall(page, lot.number))
    const invoice = await test.step("retrouver le brouillon du bail", () => findRentCallDraft(page, tenant.id))
    await test.step("valider le brouillon", () => validateDraft(page, invoice.id))
    const payment = await test.step("encaisser le paiement total", () => recordFullPayment(page, invoice.id))
    const receipt = await test.step("vérifier la quittance de la facture encaissée", () =>
      expectReceiptForInvoice(page, tenant.id, invoice, payment.amount)
    )

    expect(payment.amount).toBeGreaterThan(0)
    expect(receipt.id).toBeTruthy()
  })
})

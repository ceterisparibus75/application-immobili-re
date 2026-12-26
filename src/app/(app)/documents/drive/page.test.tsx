import { afterEach, expect, it, vi } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";
import Drive from "./page";
const st = vi.hoisted(() => ({
  host: vi.fn(),
  row: vi.fn(),
  allowed: vi.fn(),
  ctx: vi.fn(),
  decode: vi.fn(),
}));
vi.mock("next/headers", () => ({
  headers: async () => ({ get: () => st.host() ?? "example.invalid" }),
  cookies: async () => ({ get: () => ({ value: "demo" }) }),
}));
vi.mock("@/lib/active-society", () => ({
  requirePageSocietyAccess: async () => "demo",
}));
vi.mock("@/lib/action-society", () => ({
  getOptionalSocietyActionContext: st.ctx,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    society: { findUniqueOrThrow: async () => ({ name: "SCI Exemple" }) },
    appSetting: { findUnique: st.row },
  },
}));
vi.mock("@/lib/cloud-drive/sync", () => ({
  keyFor: () => "x",
  categories: {
    facture: "Factures et avoirs",
    quittance: "Quittances",
    bail: "Baux",
    avenant: "Avenants",
  },
  preset: async () => [],
  allowed: st.allowed,
  decode: st.decode,
}));
vi.mock("./actions", () => ({ driveAction: async () => {} }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  cleanup();
});
async function page(params: { result?: string; operation?: string } = {}) {
  st.allowed.mockResolvedValue(undefined);
  st.ctx.mockResolvedValue({ userId: "u" });
  return render(await Drive({ searchParams: Promise.resolve(params) }));
}
it("annonce les fournisseurs disponibles et ceux en attente", async () => {
  vi.stubEnv("CLOUD_GOOGLE_ID", "test");
  vi.stubEnv("CLOUD_GOOGLE_SECRET", "test");
  vi.stubEnv("CLOUD_DRIVE_ORIGIN", "https://example.invalid");
  vi.stubEnv("CLOUD_MICROSOFT_ID", "");
  vi.stubEnv("CLOUD_DROPBOX_ID", "");
  const ui = await page();
  for (const n of [
    "Google Drive",
    "OneDrive",
    "Dropbox",
    "Confirmer et continuer vers Google",
    "Mot de passe MyGestia",
    "Ne saisissez pas votre mot de passe Google ici.",
  ])
    expect(ui.getByText(n)).toBeTruthy();
  fireEvent.click(
    ui.getByRole("button", { name: "Confirmer et continuer vers Google" }),
  );
  expect(ui.getByRole("alert").textContent).toContain(
    "Saisissez votre mot de passe MyGestia",
  );
  fireEvent.input(ui.getByLabelText("Mot de passe MyGestia"), {
    target: { value: "test" },
  });
  expect(ui.queryByRole("alert")).toBeNull();
  expect(ui.getAllByText(/En attente de configuration/)).toHaveLength(2);
});
it("montre les arbitrages sans divulguer le jeton", async () => {
  st.row.mockResolvedValue({ value: "cipher" });
  st.decode.mockReturnValue({
    userId: "u",
    refresh: "not-displayable",
    provider: "google",
    exports: ["facture"],
    root: { name: "Dossier test" },
    scan: { ready: true, read: 2, skipped: 0 },
    review: [
      {
        conflict: true,
        key: "file",
        file: {
          side: "Drive",
          path: "Dossier test/bail.pdf",
          size: 555,
          name: "bail.pdf",
        },
      },
    ],
  });
  const ui = await page();
  expect(ui.getByText("Conserver les deux")).toBeTruthy();
  expect(ui.getByText("Tester une copie unique")).toBeTruthy();
  expect(ui.getByText("Ignorer")).toBeTruthy();
  expect(ui.container.textContent).not.toContain("not-displayable");
});
it("ne présente pas le dossier privé aux autres administrateurs", async () => {
  st.row.mockResolvedValue({ value: "cipher" });
  st.decode.mockReturnValue({
    userId: "autre",
    provider: "dropbox",
    root: { name: "Dossier privé" },
  });
  const ui = await page();
  expect(ui.container.textContent).not.toContain("Dossier privé");
});

it("oriente vers le domaine OAuth avant toute saisie", async () => {
  vi.stubEnv("CLOUD_GOOGLE_ID", "test");
  vi.stubEnv("CLOUD_GOOGLE_SECRET", "test");
  vi.stubEnv("CLOUD_DRIVE_ORIGIN", "https://app.example.invalid");
  st.host.mockReturnValue("www.example.invalid");
  const ui = await page();
  expect(
    ui.getByText("Ouvrir la connexion à Google Drive").getAttribute("href"),
  ).toBe("https://app.example.invalid/documents/drive");
  expect(
    ui.container.querySelectorAll('a[href^="https://app.example.invalid"]'),
  ).toHaveLength(1);
  expect(ui.queryByLabelText("Mot de passe MyGestia")).toBeNull();
});

it.each([
  [true, "activate", "locked", false],
  [true, undefined, "locked", false],
  [true, "activate", "password", false],
  [false, "activate", "locked", true],
  [true, "disconnect", "locked", true],
  [true, "disconnect", "password", true],
] as const)(
  "affiche le résultat selon le statut %s et l’action %s (%s)",
  async (active, operation, result, alert) => {
    st.row.mockResolvedValue({ value: "cipher" });
    st.decode.mockReturnValue({
      userId: "u",
      provider: "google",
      root: { name: "Test" },
      active,
      exports: ["facture"],
      scan: { ready: true, policy: 2, read: 1, skipped: 0 },
      review: [],
    });
    window.history.replaceState(
      null,
      "",
      "/documents/drive?view=GED&result=" +
        result +
        (operation ? "&operation=" + operation : ""),
    );
    const ui = await page({ operation, result });
    expect(window.location.search).toBe("?view=GED");
    expect(!!ui.queryByRole("alert")).toBe(alert);
    expect(!!ui.queryByText(/déjà active/)).toBe(!alert);
    if (operation === "disconnect")
      expect(ui.getByRole("alert").textContent).toContain(
        "Déconnexion refusée",
      );
    expect(
      !!ui.queryByRole("button", { name: "Activer la synchronisation" }),
    ).toBe(!active);
  },
);
it("montre le bilan précédent pendant une nouvelle rotation sans annoncer zéro conflit", async () => {
  st.row.mockResolvedValue({ value: "cipher" });
  st.decode.mockReturnValue({
    userId: "u",
    provider: "google",
    root: { name: "Test" },
    active: true,
    scan: { policy: 2, items: [{}, {}], queue: [{}], read: 0, skipped: 0 },
    progress: {
      succeeded: "2026-01-01T12:10:00Z",
      completed: "2026-01-01T11:00:00Z",
      summary: { examined: 99, conflicts: 3, remaining: 0 },
    },
  });
  const ui = await page();
  expect(ui.container.textContent).toContain(
    "99 fichiers examinés · 3 conflits",
  );
  expect(ui.container.textContent).toContain("2 fichiers recensés");
  expect(ui.container.textContent).toContain("ConflitsEn cours");
});

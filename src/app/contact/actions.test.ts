import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSend = vi.hoisted(() => vi.fn());
const mockLimit = vi.hoisted(() => vi.fn());
const mockHeaders = vi.hoisted(() => vi.fn());

vi.mock("resend", () => ({
  Resend: class {
    emails = { send: mockSend };
  },
}));
vi.mock("next/headers", () => ({ headers: mockHeaders }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));
vi.mock("@/lib/rate-limit", () => ({
  getPortalRatelimit: () => ({ limit: mockLimit }),
}));
vi.mock("@/lib/env", () => ({
  env: { RESEND_API_KEY: "re_test", EMAIL_FROM: "noreply@example.com", EMAIL_CONTACT: "contact@example.com" },
}));

import { sendContactEmail } from "./actions";

function form(overrides: Record<string, string> = {}): FormData {
  const fd = new FormData();
  const values: Record<string, string> = {
    firstName: "Jean",
    name: "Dupont",
    email: "jean@example.com",
    society: "SCI Test",
    portfolioSize: "10-50",
    plan: "starter",
    message: "Bonjour, je souhaite une démonstration.",
    rgpd: "on",
    ...overrides,
  };
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockHeaders.mockResolvedValue(new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }));
  mockLimit.mockResolvedValue({ success: true, reset: Date.now() + 1000 });
  mockSend.mockResolvedValue({ data: { id: "e1" }, error: null });
});

describe("sendContactEmail", () => {
  it("échappe les valeurs saisies dans le corps HTML", async () => {
    await expect(
      sendContactEmail(
        { success: false },
        form({ firstName: "<script>x</script>", message: '<img src=x onerror="alert(1)"> bonjour' })
      )
    ).rejects.toThrow("NEXT_REDIRECT:/contact/merci");

    const html = mockSend.mock.calls[0][0].html as string;
    expect(html).not.toContain("<script>x</script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; bonjour");
  });

  it("limite les envois par adresse IP", async () => {
    mockLimit.mockResolvedValue({ success: false, reset: Date.now() + 60_000 });

    const result = await sendContactEmail({ success: false }, form());

    expect(mockLimit).toHaveBeenCalledWith("contact:10.0.0.1");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Trop de messages/);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("ignore silencieusement un envoi dont le champ piège est rempli", async () => {
    await expect(sendContactEmail({ success: false }, form({ website: "http://spam.example" }))).rejects.toThrow(
      "NEXT_REDIRECT:/contact/merci"
    );
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockLimit).not.toHaveBeenCalled();
  });
});

it.each(["dataroom", "transfert", "marque"])("accepte une demande %s sans portefeuille immobilier", async plan => {
  await expect(sendContactEmail({success:false},form({plan,portfolioSize:"none"}))).rejects.toThrow("NEXT_REDIRECT:/contact/merci");
  expect(mockSend.mock.calls[0][0].html).toContain("Sans portefeuille immobilier");
});

it("refuse toute offre inconnue",async()=>{
  const result=await sendContactEmail({success:false},form({plan:"offre non reconnue"}));
  expect(result.success).toBe(false);
  expect(mockSend).not.toHaveBeenCalled();
});

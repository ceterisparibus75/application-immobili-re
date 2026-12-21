import { it, expect, vi } from "vitest";
import { trustedIp } from "./trusted-ip";
import { unsafeInvoiceText } from "./bank-coordinates-detection";
import { updateSocietySchema } from "@/validations/society";
import { updateTenantSchema } from "@/validations/tenant";

const id = "clh3x2z4k0000qh8g7z1y2v3t";
const dummy = "FR00 0000 0000 0000 0000 0000 000";

it.each(["legalMentions", "signatoryName", "name"])("bloque les coordonnées dans %s", field => {
  const society = { [field]: dummy };
  expect(updateSocietySchema.safeParse({ id, ...society }).success).toBe(false);
  expect(unsafeInvoiceText({ society })).toBe(true);
});
it("protège le nom du locataire et les anciens documents", () => {
  expect(updateTenantSchema.safeParse({ id, displayName: dummy }).success).toBe(false);
  expect(unsafeInvoiceText({ tenant: { displayName: dummy } })).toBe(true);
  expect(unsafeInvoiceText({ tenant: { name: dummy } })).toBe(true);
});
it("accepte uniquement les logos locaux et les préfixes simples", () => {
  expect(updateSocietySchema.safeParse({ id, logoUrl: "logos/other/test.jpg" }).success).toBe(false);
  expect(updateSocietySchema.safeParse({ id, invoicePrefix: "A;" }).success).toBe(false);
  expect(updateSocietySchema.safeParse({ id, invoicePrefix: "B-1", logoUrl: "logos/"+id+"/123_logo.png" }).success).toBe(true);
});
it("utilise uniquement la source Vercel sur Vercel", () => {
  vi.stubEnv("VERCEL", "1");
  try {
    expect(trustedIp(new Headers({"x-forwarded-for":"192.0.2.1"}))).toBeUndefined();
    expect(trustedIp(new Headers({"x-vercel-forwarded-for":"192.0.2.2"}))).toBe("192.0.2.2");
  } finally { vi.unstubAllEnvs(); }
});

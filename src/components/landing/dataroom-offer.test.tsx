import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DataroomPricing, DataroomShowcase } from "./dataroom-offer";
import { roomPlans } from "@/lib/dataroom-plans";
import { plans } from "./data";
it("publie les trois correspondances commerciales sans quatrième tarif", () => {
  const html = renderToStaticMarkup(<DataroomPricing />);
  expect(plans).toHaveLength(3);
  for (const p of Object.values(roomPlans)) {
    expect(html).toContain("Abonnement " + p.subscription);
    expect(html).toContain("Dataroom " + p.name);
    expect(p.name).toBe(p.subscription);
    expect(plans.find((x) => x.name === p.subscription)?.features.some((f) => f.startsWith("Dataroom"))).toBe(true);
  }
  expect(html).toContain("configuration distincte");
  expect(renderToStaticMarkup(<DataroomShowcase />)).toContain("/pricing#dataroom");
});
it("n'annonce que les plafonds activés", () => {
  try {
    vi.stubEnv("TRANSFERS_ENABLED", "false");
    expect(renderToStaticMarkup(<DataroomPricing />)).not.toContain("Go par envoi");
    vi.stubEnv("TRANSFERS_ENABLED", "true");
    vi.stubEnv("TRANSFERS_CAP_GB", "2");
    const pilot = renderToStaticMarkup(<DataroomPricing />);
    expect(pilot.match(/2 Go par envoi/g)).toHaveLength(3);
    vi.stubEnv("TRANSFERS_CAP_GB", "25");
    const prices = renderToStaticMarkup(<DataroomPricing />);
    for (const n of [2, 10, 25]) expect(prices).toContain(n + " Go par envoi");
    expect(renderToStaticMarkup(<DataroomShowcase />)).toContain("lien individuel");
  } finally {
    vi.unstubAllEnvs();
  }
});

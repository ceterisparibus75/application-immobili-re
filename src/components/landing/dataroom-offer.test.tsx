import { expect, it } from "vitest";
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
    expect(plans.find((x) => x.name === p.subscription)?.features.some((f) => f.includes("Dataroom " + p.name))).toBe(
      true,
    );
  }
  expect(html).toContain("configuration distincte");
  expect(renderToStaticMarkup(<DataroomShowcase />)).toContain("/pricing#dataroom");
});

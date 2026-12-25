// @vitest-environment node
import { it, expect, vi, afterEach } from "vitest";
import { dailyFeeds, german, finnish } from "./euribor";
import { policySchema, type Policy } from "./index-policy";
import { reset, refresh } from "./indices";
import type { Terms } from "./advance";

const policy: Policy = { series: "FIX3M", lag: 2, cadence: "daily", maxJumpBps: 100 };
const terms: Terms = {
  rateBps: 125,
  duration: 90,
  basis: 360,
  priority: "capital",
  afterDue: "continue",
  variable: { index: "Fictif", policy, fixings: [], floor: 0, cap: 900 },
};
const today = "2026-04-07",
  now = new Date(today + "T14:45:00Z");
const get = async (time = now) =>
  (await dailyFeeds(new Map([["FIX3M", "2026-03-01"]]), today, time)).get("FIX3M")!;
const key = "BBIG1.D.D0.EUR.MMKT.EURIBOR.M03.BID._Z";
const csv =
  "," +
  key +
  "," +
  key +
  "_FLAGS\nunit,% p.a.,\nunit multiplier,One,\n2026-04-01,-0.125,\n2026-04-02,.,No value available";
function xml(latest = false, value = "-0.125", date = "2026-04-01") {
  const group = latest ? "matrix1_Title_Collection" : "col_grp_currency_Collection";
  return (
    '<Report Name="euribor_korot_' +
    (latest ? "today_xml" : "xml_short") +
    '_en"><data><period_Collection><period value="' +
    date +
    '"><' +
    group +
    '><rate name="3 month (act/365)"><intr value="8.888"/></rate><rate name="3 month (act/360)"><intr value="' +
    value +
    '"/></rate></' +
    group +
    "></period></period_Collection></data></Report>"
  );
}
function mock(de: string, fi: string, last: string) {
  vi.stubEnv("EURIBOR_DAILY_LICENSED", "true");
  const fetcher = vi.fn(
    async (url: string) =>
      new Response(url.includes("bundesbank") ? de : url.includes("today_xml") ? last : fi),
  );
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it("sépare jours TARGET et mois, y compris Pâques", () => {
  expect(reset(policy, today).period).toBe("2026-04-01");
  expect(reset({ ...policy, lag: 0 }, "2026-04-06").period).toBe("2026-04-02");
  expect(policySchema.safeParse({ ...policy, lag: 6 }).success).toBe(false);
  expect(reset({ ...policy, cadence: "quarterly" }, today).until).toBe("2026-07-01");
});
it("ne contacte aucune source sans activation serveur", async () => {
  const fetcher = mock("", "", "");
  vi.stubEnv("EURIBOR_DAILY_LICENSED", "false");
  expect((await get()).error).toContain("licence");
  expect(fetcher).not.toHaveBeenCalled();
});
it("valide unité, échéance, base et jours de publication", () => {
  expect(() => german("FIX1M", csv)).toThrow();
  expect(() => german("FIX3M", csv.replace("% p.a.", "bp"))).toThrow();
  expect(finnish(xml(false, "1.100", "2026-04-06"), false, ["FIX3M"]).get("FIX3M")?.size).toBe(0);
  expect(finnish(xml(), false, ["FIX3M"]).get("FIX3M")?.get("2026-04-01")).toBe("-0.125");
});
it("complète par date et conserve la provenance sans compter deux fois", async () => {
  mock(csv, xml(), xml(true, "0.123", "2026-04-02"));
  const feed = await get();
  expect(feed.sources?.get("2026-04-01")).toBe("Bundesbank");
  expect(feed.sources?.get("2026-04-02")).toContain("Finlande");
  const saved = refresh(terms, today, today, now, feed);
  expect(saved.sync?.observations[today]).toMatchObject({ source: "Bundesbank", raw: "-0.125" });
  expect(refresh(saved, today, today, now, feed)).toEqual(saved);
});
it("refuse les cotations divergentes", async () => {
  mock(csv, xml(false, "1.000"), xml(true));
  const saved = refresh(terms, today, today, now, await get());
  expect(saved.sync?.issue).toContain("divergentes");
  expect(saved.variable?.fixings).toHaveLength(0);
});
it("distingue délai de publication et cotation absente", async () => {
  mock(csv, xml(), xml(true));
  const t = { ...terms, variable: { ...terms.variable!, policy: { ...policy, lag: 1 } } };
  const morning = new Date(today + "T07:45Z");
  expect(refresh(t, today, today, morning, await get(morning)).sync?.pending).toBe("2026-04-02");
  expect(refresh(t, today, today, now, await get()).sync?.issue).toContain("manquante");
});
it("réessaie trois fois et conserve le secours finlandais", async () => {
  vi.useFakeTimers();
  const request = mock("erreur", xml(), xml(true));
  const job = get();
  await vi.runAllTimersAsync();
  const feed = await job;
  expect(request).toHaveBeenCalledTimes(5);
  expect(feed.sources?.get("2026-04-01")).toContain("Finlande");
});

it("alerte après épuisement des reprises sans inventer un taux", async () => {
  vi.useFakeTimers();
  const request = mock("erreur", "erreur", "erreur");
  const job = get();
  await vi.runAllTimersAsync();
  const result = refresh(terms, today, today, now, await job);
  expect(request).toHaveBeenCalledTimes(9);
  expect(result.sync?.issue).toContain("deux banques centrales");
  expect(result.variable?.fixings).toEqual([]);
});

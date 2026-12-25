import Papa from "papaparse";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { dailySeries, type Daily } from "./index-policy";
import { open, type Feed } from "./indices";

const key = (code: Daily) => "BBIG1.D.D0.EUR.MMKT.EURIBOR." + dailySeries[code][1] + ".BID._Z";
const finland =
  "https://reports.suomenpankki.fi/WebForms/ReportViewerPage.aspx?report=/tilastot/markkina-_ja_hallinnolliset_korot/euribor_korot_";
const date = /^\d{4}-\d\d-\d\d$/;
function add(feed: Feed, day: string, value: string) {
  if (!date.test(day) || new Date(day).toISOString().slice(0, 10) !== day || feed.has(day))
    throw Error("Date invalide");
  // The Finnish history also includes carried forward values on closed days.
  if (!open(day) || value === "" || value === ".") return;
  if (!/^-?\d+(\.\d{1,3})?$/.test(value) || Math.abs(Number(value)) > 100) throw Error("Cotation invalide");
  feed.set(day, value);
}

export function german(code: Daily, text: string) {
  const { data, errors } = Papa.parse<string[]>(text, { skipEmptyLines: true, delimiter: "," });
  if (
    errors.length ||
    data[0]?.[1] !== key(code) ||
    data[0]?.[2] !== key(code) + "_FLAGS" ||
    !data.some(([k, v]) => k === "unit" && v === "% p.a.") ||
    !data.some(([k, v]) => k === "unit multiplier" && v === "One")
  )
    throw Error("Série allemande invalide");
  const feed: Feed = new Map();
  for (const [d, v, flag] of data) if (date.test(d) && !flag) add(feed, d, v);
  return feed;
}
export function finnish(text: string, latest: boolean, codes: Daily[]) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text) || XMLValidator.validate(text) !== true) throw Error("XML invalide");
  const report = new XMLParser({
    ignoreAttributes: false,
    processEntities: false,
    isArray: (name) => name === "period" || name === "rate",
  }).parse(text).Report;
  if (report?.["@_Name"] !== "euribor_korot_" + (latest ? "today_xml" : "xml_short") + "_en")
    throw Error("Rapport invalide");
  const feeds = new Map(codes.map((c) => [c, new Map<string, string>()]));
  for (const p of report.data.period_Collection.period) {
    const rates = p[latest ? "matrix1_Title_Collection" : "col_grp_currency_Collection"].rate;
    for (const [code, feed] of feeds) {
      const tenor = dailySeries[code][1];
      const label = Number(tenor.slice(1)) + (tenor === "W01" ? " week" : " month") + " (act/360)";
      for (const rate of rates) if (rate["@_name"] === label) add(feed, p["@_value"], rate.intr["@_value"]);
    }
  }
  return feeds;
}

async function retrieve<T>(url: string, parse: (s: string) => T) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(12000),
        cache: "no-store",
        redirect: "error",
      });
      if (!response.ok) throw Error();
      const text = await response.text();
      if (!text || text.length > 5000000) throw Error();
      return parse(text);
    } catch {
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
  return null;
}

export async function dailyFeeds(starts: Map<Daily, string>, today: string, now: Date) {
  const codes = [...starts.keys()];
  const results = new Map<Daily, Feed>();
  if (!codes.length) return results;
  if (process.env.EURIBOR_DAILY_LICENSED !== "true") {
    for (const code of codes)
      results.set(
        code,
        Object.assign(new Map<string, string>(), {
          error: "Accès Euribor quotidien désactivé. Vérifier la licence EMMI et la configuration serveur.",
        }),
      );
    return results;
  }
  const [de, history, latest] = await Promise.all([
    Promise.all(
      codes.map((code) =>
        retrieve(
          "https://api.statistiken.bundesbank.de/rest/data/" +
            key(code).replace(".", "/") +
            "?format=csv&lang=en&startPeriod=" +
            starts.get(code) +
            "&endPeriod=" +
            today,
          (s) => german(code, s),
        ),
      ),
    ),
    ...[false, true].map((latest) =>
      retrieve(finland + (latest ? "today_xml" : "xml_short") + "_en&output=xml", (s) =>
        finnish(s, latest, codes),
      ),
    ),
  ]);
  // Delayed feeds are expected by the afternoon of the following TARGET day.
  let cutoff = today;
  if (now.getUTCHours() < 14) cutoff = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  while (!open(cutoff)) cutoff = new Date(Date.parse(cutoff) - 86400000).toISOString().slice(0, 10);
  codes.forEach((code, i) => {
    const sources = new Map<string, string>(),
      conflicts = new Set<string>();
    const feed: Feed = Object.assign(new Map<string, string>(), {
      sources,
      conflicts,
      expectedAfter: cutoff,
    });
    for (const [name, values] of [
      ["Bundesbank", de[i]],
      ["Banque de Finlande", history?.get(code)],
      ["Banque de Finlande · dernière publication", latest?.get(code)],
    ] as const) {
      for (const [day, value] of values ?? []) {
        if (day < starts.get(code)! || day > today || conflicts.has(day)) continue;
        if (feed.has(day) && Number(feed.get(day)) !== Number(value)) {
          conflicts.add(day);
          feed.delete(day);
          sources.delete(day);
        } else if (!feed.has(day)) {
          feed.set(day, value);
          sources.set(day, name);
        }
      }
    }
    if (!feed.size && !conflicts.size)
      feed.error =
        "Cotation Euribor indisponible auprès des deux banques centrales. Nouvelle tentative au contrôle suivant.";
    results.set(code, feed);
  });
  return results;
}

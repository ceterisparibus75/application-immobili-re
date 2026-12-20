import { expect, it } from "vitest";
import { formatLetterHtml, previewHtml } from "./letter-html";
import { interpolateTemplate } from "./letter-templates";

it("conserve le format, sans accepter les attributs ou le balisage inconnu", () => {
  const clean = formatLetterHtml('<p><strong>Bonjour</strong></p><section titre="x">Note</section>');
  expect(clean).toContain("<p><strong>Bonjour</strong></p>");
  expect(clean).not.toContain("<section");
  expect(formatLetterHtml(clean)).toBe(clean);
});
it("rend les variables comme texte en aperçu et en sortie", () => {
  const values = { address: "<b>Essai</b> & suite" };
  for (const html of [previewHtml("<p>{{address}}</p>", values, false, []), interpolateTemplate("<p>{{address}}</p>", values)]) {
    expect(html).toContain("&lt;b&gt;Essai&lt;/b&gt; &amp; suite");
    expect(html).not.toContain("<b>");
  }
});

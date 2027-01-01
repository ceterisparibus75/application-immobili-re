// @vitest-environment node
import { it, expect } from "vitest";
import { AFRelationship, PDFArray, PDFDict, PDFDocument, PDFName, PDFStream, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { normalizeFacturXmp } from "./facturx-xmp";

const key = PDFName.of;
const note = Buffer.from("<test>Crédit fictif à vérifier</test>");
const body = '<rdf:Description xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#" xmlns:about="">' +
  '<fx:DocumentFileName>factur-x.xml</fx:DocumentFileName></rdf:Description>';
const header = '<?xpacket begin="\xff" id="W5M0MpCehiHzreSzNTczkc9d"?>';
const fields = '<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" rdf:about=""><dc:creator><rdf:Seq/></dc:creator></rdf:Description>' +
  '<rdf:Description xmlns:pdf="http://ns.adobe.com/pdf/1.3/" rdf:about=""><pdf:Producer>test</pdf:Producer></rdf:Description>' +
  '<rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" rdf:about=""></rdf:Description>';
const packet = Buffer.from(header + '<root xmlns:rdf="urn:test">' + fields + body + '</root><?xpacket end="w"?>', "latin1");

async function sample(data: Uint8Array, duplicate = false, content = note) {
  const d = await PDFDocument.create();
  d.addPage();
  const stream = d.context.stream(data, { Type: "Metadata", Subtype: "XML" });
  d.catalog.set(key("Metadata"), d.context.register(stream));
  await d.attach(content, "factur-x.xml", { afRelationship: AFRelationship.Alternative });
  if (duplicate) await d.attach(content, "factur-x.xml", { afRelationship: AFRelationship.Alternative });
  return d.save();
}

it("corrige le préambule et la déclaration connue, sans réécrire un document déjà corrigé", async () => {
  const out = await normalizeFacturXmp(await sample(packet));
  const d = await PDFDocument.load(out, { updateMetadata: false });
  const raw = d.catalog.lookup(key("Metadata"), PDFStream).getContents();
  const text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  expect(text.startsWith(header.replace("\xff", "\uFEFF"))).toBe(true);
  expect(text).toContain(body.replace("xmlns:about", "rdf:about"));
  expect(text).not.toContain("<dc:creator>");
  const spec = d.catalog.lookup(key("AF"), PDFArray).lookup(0, PDFDict);
  const stream = spec.lookup(key("EF"), PDFDict).lookup(key("F"), PDFStream);
  if (!(stream instanceof PDFRawStream)) throw Error("Flux absent");
  expect(Buffer.from(decodePDFRawStream(stream).decode())).toEqual(note);
  expect(await normalizeFacturXmp(out)).toEqual(out);
});

it.each([
  ["préambule inconnu", packet.subarray(1)],
  ["paquet doublé", Buffer.concat([packet, packet])],
  ["autre octet invalide", Buffer.from(packet.toString("latin1").replace("urn:test", "urn:\xff"), "latin1")],
  ["XML déséquilibré", Buffer.from(packet.toString("latin1").replace("</root>", ""), "latin1")],
] as const)("refuse %s", async (_, data) => {
  await expect(normalizeFacturXmp(await sample(data))).rejects.toThrow();
});

it("refuse deux pièces de même nom", async () => {
  await expect(normalizeFacturXmp(await sample(packet, true))).rejects.toThrow();
});

it("aligne les champs Info, les dates et les caractères spéciaux sans doublon", async () => {
  const d = await PDFDocument.load(await sample(packet), { updateMetadata: false });
  d.setTitle('Titre <test> & "fiction"');
  d.setAuthor("Crédit d’été");
  d.setSubject("Avoir </rdf:li> $&");
  d.setKeywords(["fictif", "réglé"]);
  d.setCreator("Outil & Cie");
  d.setProducer("Générateur > essai");
  d.setCreationDate(new Date("2026-01-02T03:04:05.900Z"));
  d.setModificationDate(new Date("2026-02-02T03:04:05.900Z"));
  const out = await normalizeFacturXmp(await d.save());
  const doc = await PDFDocument.load(out, { updateMetadata: false });
  const raw = doc.catalog.lookup(key("Metadata"), PDFStream).getContents();
  const text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  expect(text).toContain('<dc:title><rdf:Alt><rdf:li xml:lang="x-default">Titre &lt;test&gt; &amp; &quot;fiction&quot;');
  expect(text).toContain("<dc:creator><rdf:Seq><rdf:li>Crédit d’été</rdf:li>");
  expect(text).toContain('<dc:description><rdf:Alt><rdf:li xml:lang="x-default">Avoir &lt;/rdf:li&gt; $&amp;');
  expect(text).toContain("<pdf:Keywords>fictif réglé</pdf:Keywords>");
  expect(text).toContain("<xmp:CreatorTool>Outil &amp; Cie</xmp:CreatorTool>");
  expect(text).toContain("<pdf:Producer>Générateur &gt; essai</pdf:Producer>");
  expect(text).toContain("<xmp:CreateDate>2026-01-02T03:04:05.000Z</xmp:CreateDate>");
  expect(text).toContain("<xmp:ModifyDate>2026-02-02T03:04:05.000Z</xmp:ModifyDate>");
  expect(text.match(/<pdf:Producer>/g)).toHaveLength(1);
  expect(doc.getTitle()).toBe(d.getTitle());
  expect(await normalizeFacturXmp(out)).toEqual(out);
});

it("ne supprime pas silencieusement une propriété non prévue", async () => {
  const input = packet.toString("latin1").replace("<pdf:Producer>", "<pdf:Custom/><pdf:Producer>");
  await expect(normalizeFacturXmp(await sample(Buffer.from(input, "latin1")))).rejects.toThrow();
});

it("refuse un caractère interdit dans le dictionnaire Info", async () => {
  const d = await PDFDocument.load(await sample(packet));
  d.setAuthor("A\u0001B");
  await expect(normalizeFacturXmp(await d.save())).rejects.toThrow();
});

it.each([
  ["EN 16931", "urn:cen.eu:en16931:2017", true],
  ["BASIC", "urn:cen.eu:en16931:2017", false],
  ["EN 16931", "urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:basic", false],
] as const)("vérifie la concordance entre %s et %s", async (level, id, valid) => {
  const metadata = packet.toString("latin1").replace("<fx:DocumentFileName>",
    `<fx:ConformanceLevel>${level}</fx:ConformanceLevel><fx:DocumentFileName>`);
  const content = Buffer.from(`<rsm:CrossIndustryInvoice xmlns:rsm="urn:rsm" xmlns:ram="urn:ram">
    <rsm:ExchangedDocumentContext><ram:GuidelineSpecifiedDocumentContextParameter>
      <ram:ID>${id}</ram:ID>
    </ram:GuidelineSpecifiedDocumentContextParameter></rsm:ExchangedDocumentContext>
  </rsm:CrossIndustryInvoice>`);
  const result = normalizeFacturXmp(await sample(Buffer.from(metadata,"latin1"),false,content), true);
  if (valid) {
    await expect(result).resolves.toBeDefined();
    const normalized = await result;
    expect(normalized.toString("latin1")).toContain("/Subtype /text#2Fxml");
    expect(await normalizeFacturXmp(normalized,true)).toEqual(normalized);
  }
  else await expect(result).rejects.toThrow();
});

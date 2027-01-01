import { XMLParser, XMLValidator } from "fast-xml-parser";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFStream, PDFRawStream, PDFRef, PDFString, PDFHexString } from "pdf-lib";

const key = PDFName.of;
const prefix = '<?xpacket begin="';
const suffix = '" id="W5M0MpCehiHzreSzNTczkc9d"?>';
const fxDescription = '<rdf:Description xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#" ';
const badNamespace = fxDescription + 'xmlns:about="">';

function requireKnown(value: unknown): asserts value {
  if (!value) throw new Error("Structure Factur-X ou métadonnées XMP ambiguës.");
}

function attachment(doc: PDFDocument) {
  const af = doc.catalog.lookup(key("AF"), PDFArray);
  const files = doc.catalog.lookup(key("Names"), PDFDict).lookup(key("EmbeddedFiles"), PDFDict);
  const entries = files.lookup(key("Names"), PDFArray);
  requireKnown(!files.has(key("Kids")) && af.size() === 1 && entries.size() === 2);
  const name = entries.lookup(0);
  requireKnown((name instanceof PDFString || name instanceof PDFHexString) && name.decodeText() === "factur-x.xml");
  const spec = entries.lookup(1, PDFDict);
  requireKnown(af.lookup(0) === spec && spec.get(key("AFRelationship")) === key("Alternative"));
  const stream = spec.lookup(key("EF"), PDFDict).lookup(key("F"));
  requireKnown(stream instanceof PDFRawStream);
  return stream;
}

// Contrôle de concordance sur le document produit ici. Aucune conversion par retouche XMP.
function verifyProfile(packet: string, stream: PDFRawStream) {
  const part = new TextDecoder("utf-8",{fatal:true}).decode(decodePDFRawStream(stream).decode());
  requireKnown(XMLValidator.validate(part) === true);
  const cii = new XMLParser({processEntities:false}).parse(part);
  const guideline = cii?.["rsm:CrossIndustryInvoice"]?.["rsm:ExchangedDocumentContext"]
    ?.["ram:GuidelineSpecifiedDocumentContextParameter"]?.["ram:ID"];
  const description = packet.split(fxDescription)[1]?.split("</rdf:Description>")[0];
  requireKnown(guideline === "urn:cen.eu:en16931:2017" &&
    packet.split("<fx:ConformanceLevel").length === 2 &&
    description?.includes("<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>"));
}

// Le dictionnaire Info final est la référence, y compris pour les dates à la seconde.
function escaped(value: string) {
  for (const char of value) {
    const n = char.codePointAt(0)!;
    requireKnown(n === 9 || n === 10 || n === 13 ||
      (n >= 32 && n <= 0xd7ff) || (n >= 0xe000 && n <= 0xfffd) || n >= 0x10000);
  }
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&apos;").replaceAll("\r", "&#13;");
}

function reconcileInfo(packet: string, doc: PDFDocument) {
  const title = doc.getTitle();
  const author = doc.getAuthor();
  const subject = doc.getSubject();
  const keywords = doc.getKeywords();
  const creator = doc.getCreator();
  const producer = doc.getProducer();
  const created = doc.getCreationDate()?.toISOString();
  const modified = doc.getModificationDate()?.toISOString();
  requireKnown(created && modified);

  // Modifier uniquement les trois descriptions connues du générateur.
  // Les schémas d’extension, l’identification PDF/A et la pièce restent intacts.
  function sync(namespace: string, uri: string, fields: Record<string, string>) {
    const start = `<rdf:Description xmlns:${namespace}="${uri}" rdf:about="">`;
    const end = "</rdf:Description>";
    const parts = packet.split(start);
    requireKnown(parts.length === 2);
    const stop = parts[1].indexOf(end);
    requireKnown(stop >= 0);
    const body = parts[1].slice(0, stop);
    const seen = new Set<string>();
    for (const tag of body.matchAll(/<([\w:.-]+)(?=[\s/>])/g)) {
      if (["rdf:Seq", "rdf:Alt", "rdf:li"].includes(tag[1])) continue;
      requireKnown(Object.hasOwn(fields, tag[1]) && !seen.has(tag[1]));
      seen.add(tag[1]);
    }
    const content = Object.values(fields).filter(Boolean).join("\n      ");
    packet = parts[0] + start + "\n      " + content + "\n    " + parts[1].slice(stop);
  }
  const alt = (s: string) => `<rdf:Alt><rdf:li xml:lang="x-default">${escaped(s)}</rdf:li></rdf:Alt>`;
  sync("dc", "http://purl.org/dc/elements/1.1/", {
    "dc:format": "<dc:format>application/pdf</dc:format>",
    "dc:date": `<dc:date><rdf:Seq><rdf:li>${created}</rdf:li></rdf:Seq></dc:date>`,
    "dc:title": title ? `<dc:title>${alt(title)}</dc:title>` : "",
    "dc:creator": author ? `<dc:creator><rdf:Seq><rdf:li>${escaped(author)}</rdf:li></rdf:Seq></dc:creator>` : "",
    "dc:description": subject ? `<dc:description>${alt(subject)}</dc:description>` : "",
  });
  sync("pdf", "http://ns.adobe.com/pdf/1.3/", {
    "pdf:Producer": producer ? `<pdf:Producer>${escaped(producer)}</pdf:Producer>` : "",
    "pdf:Keywords": keywords ? `<pdf:Keywords>${escaped(keywords)}</pdf:Keywords>` : "",
    "pdf:PDFVersion": "<pdf:PDFVersion>1.7</pdf:PDFVersion>",
  });
  sync("xmp", "http://ns.adobe.com/xap/1.0/", {
    "xmp:CreatorTool": creator ? `<xmp:CreatorTool>${escaped(creator)}</xmp:CreatorTool>` : "",
    "xmp:CreateDate": `<xmp:CreateDate>${created}</xmp:CreateDate>`,
    "xmp:ModifyDate": `<xmp:ModifyDate>${modified}</xmp:ModifyDate>`,
    "xmp:MetadataDate": `<xmp:MetadataDate>${modified}</xmp:MetadataDate>`,
  });
  return packet;
}

/** Uniquement sur la sortie non signée du générateur local, avant stockage. */
export async function normalizeFacturXmp(pdf: Uint8Array, requireEN16931 = false): Promise<Buffer> {
  const options = { updateMetadata: false, throwOnInvalidObject: true };
  const doc = await PDFDocument.load(pdf, options);
  const ref = doc.catalog.get(key("Metadata"));
  requireKnown(ref instanceof PDFRef);
  const stream = doc.catalog.lookup(key("Metadata"), PDFStream);
  requireKnown(stream.dict.get(key("Type")) === key("Metadata") &&
    stream.dict.get(key("Subtype")) === key("XML") && !stream.dict.has(key("Filter")));
  const original = Buffer.from(stream.getContents());
  const embedded = attachment(doc);
  const xml = Buffer.from(embedded.getContents());

  // node-zugferd transmet une chaîne à pdf-lib qui tronque U+FEFF en 0xFF.
  // Seul le préambule connu est récupérable, jamais de décodage permissif.
  const legacy = Buffer.from(prefix + "\xff" + suffix, "latin1");
  const bytes = original.subarray(0, legacy.length).equals(legacy)
    ? Buffer.concat([Buffer.from(prefix + "\uFEFF" + suffix), original.subarray(legacy.length)])
    : original;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  requireKnown(text.startsWith(prefix + "\uFEFF" + suffix) && text.endsWith('<?xpacket end="w"?>') &&
    text.split("<?xpacket").length === 3 && text.split(fxDescription).length === 2 &&
    text.includes("<fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>"));
  // La même version fournit une déclaration de préfixe vide à la place de rdf:about.
  const fixed = text.replace(badNamespace, fxDescription + 'rdf:about="">');
  requireKnown(fixed.includes(fxDescription + 'rdf:about="">') && XMLValidator.validate(fixed) === true);
  if (requireEN16931) verifyProfile(fixed,embedded);
  const synced = reconcileInfo(fixed, doc);
  requireKnown(XMLValidator.validate(synced) === true);
  const utf8 = Buffer.from(synced);
  const mime = embedded.dict.get(key("Subtype"));
  if (requireEN16931) {
    requireKnown(mime === undefined || mime === key("application/xml") || mime === key("text/xml"));
    embedded.dict.set(key("Subtype"), key("text/xml"));
  }
  if (utf8.equals(original) && (!requireEN16931 || mime === key("text/xml"))) return Buffer.from(pdf);

  doc.context.assign(ref, PDFRawStream.of(stream.dict.clone(), utf8));
  const result = await doc.save({ updateFieldAppearances: false });
  const check = await PDFDocument.load(result, options);
  requireKnown(utf8.equals(check.catalog.lookup(key("Metadata"), PDFStream).getContents()) &&
    xml.equals(attachment(check).getContents()));
  if (requireEN16931) requireKnown(attachment(check).dict.get(key("Subtype")) === key("text/xml"));
  return Buffer.from(result);
}

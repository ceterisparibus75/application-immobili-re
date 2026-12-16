import { Document, Page, View, Text, Image, StyleSheet, renderToBuffer, type DocumentProps } from "@react-pdf/renderer";
import React, { type ReactElement } from "react";
import { buildStorageFileName } from "@/lib/storage-path";
import { buildRevisionLetterContent, fmtDateFr, type RevisionLetterData } from "@/lib/revision-letter";

const GRAY = "#6b7280";
const DARK = "#111827";
const BORDER = "#e5e7eb";
const LIGHT_BG = "#f9fafb";

const s = StyleSheet.create({
  page: { fontFamily: "Helvetica", fontSize: 10, color: DARK, paddingTop: 50, paddingBottom: 70, paddingHorizontal: 55, lineHeight: 1.4 },
  headerRow: { flexDirection: "row", marginBottom: 28 },
  emitter: { flex: 1, paddingRight: 16 },
  recipient: { width: 210, paddingTop: 40 },
  logo: { maxHeight: 60, maxWidth: 160, marginBottom: 8, objectFit: "contain" },
  companyName: { fontSize: 12, fontFamily: "Helvetica-Bold", marginBottom: 2 },
  bold: { fontFamily: "Helvetica-Bold" },
  small: { fontSize: 8.5, color: GRAY },
  place: { textAlign: "right", fontSize: 9.5, marginBottom: 18 },
  subject: { fontSize: 10, fontFamily: "Helvetica-Bold", marginBottom: 14 },
  para: { marginBottom: 9, textAlign: "justify" },
  table: { borderWidth: 1, borderColor: BORDER, marginVertical: 10 },
  row: { flexDirection: "row", borderBottomWidth: 1, borderColor: BORDER },
  rowLast: { flexDirection: "row" },
  cellLabel: { width: 170, padding: 5, backgroundColor: LIGHT_BG, fontSize: 9, color: GRAY },
  cellValue: { flex: 1, padding: 5, fontSize: 9.5 },
  formula: { fontFamily: "Courier", fontSize: 8, backgroundColor: LIGHT_BG, padding: 6, marginBottom: 10 },
  legalTitle: { fontSize: 9, fontFamily: "Helvetica-Bold", marginTop: 6, marginBottom: 3 },
  legal: { fontSize: 8.5, color: "#374151", marginBottom: 4, textAlign: "justify" },
  notice: { fontSize: 8.5, borderWidth: 1, borderColor: "#f59e0b", backgroundColor: "#fffbeb", padding: 6, marginVertical: 8 },
  signature: { marginTop: 22, alignItems: "flex-end" },
  footer: { position: "absolute", bottom: 24, left: 55, right: 55, borderTopWidth: 1, borderColor: BORDER, paddingTop: 5 },
  footerText: { fontSize: 7, color: GRAY, textAlign: "center" },
});

export function RevisionLetterPdf({ data }: { data: RevisionLetterData }) {
  const content = buildRevisionLetterContent(data);
  const soc = data.society;
  const footer = [soc.name, ...soc.addressLines, soc.siret ? `SIRET ${soc.siret}` : null, soc.email ?? null]
    .filter((p): p is string => Boolean(p))
    .join(" · ");
  const city = soc.addressLines[soc.addressLines.length - 1]?.replace(/^\d{5}\s*/, "") ?? "";

  return (
    <Document title={content.subject}>
      <Page size="A4" style={s.page}>
        <View style={s.headerRow}>
          <View style={s.emitter}>
            {soc.logoDataUrl ? (
              // eslint-disable-next-line jsx-a11y/alt-text -- Image @react-pdf (pas de balise HTML)
              <Image src={soc.logoDataUrl} style={s.logo} />
            ) : null}
            <Text style={s.companyName}>{soc.name}</Text>
            {soc.addressLines.map((l) => (
              <Text key={l} style={s.small}>{l}</Text>
            ))}
            {soc.phone ? <Text style={s.small}>Tél. {soc.phone}</Text> : null}
            {soc.email ? <Text style={s.small}>{soc.email}</Text> : null}
            {soc.siret ? <Text style={s.small}>SIRET {soc.siret}</Text> : null}
          </View>
          <View style={s.recipient}>
            <Text style={s.bold}>{data.tenant.name}</Text>
            {data.tenant.addressLines.map((l) => (
              <Text key={l}>{l}</Text>
            ))}
          </View>
        </View>

        <Text style={s.place}>
          {city ? `${city}, le ` : "Le "}
          {fmtDateFr(data.letterDate)}
        </Text>

        {content.deliveryNotice && !data.triennialInformation ? <Text style={[s.small, s.bold, { marginBottom: 4 }]}>Lettre recommandée avec demande d&apos;avis de réception</Text> : null}
        <Text style={s.subject}>Objet : {content.subject}</Text>

        <Text style={s.para}>{content.greeting}</Text>
        <Text style={s.para}>{content.intro}</Text>
        {data.propertyAddress ? <Text style={[s.para, s.small]}>Adresse du bien : {data.propertyAddress}</Text> : null}

        <View style={s.table}>
          {content.rows.map((r, i) => (
            <View key={r.label} style={i === content.rows.length - 1 ? s.rowLast : s.row}>
              <Text style={s.cellLabel}>{r.label}</Text>
              <Text style={[s.cellValue, r.bold ? s.bold : {}]}>{r.value}</Text>
            </View>
          ))}
        </View>

        {data.formula ? <Text style={s.formula}>Calcul : {data.formula}</Text> : null}

        <Text style={s.para}>{content.effectSentence}</Text>

        <Text style={s.legalTitle}>Base légale et contractuelle</Text>
        {content.legalBasis.map((l) => (
          <Text key={l} style={s.legal}>{l}</Text>
        ))}

        {content.deliveryNotice ? <Text style={s.notice}>{content.deliveryNotice}</Text> : null}

        <Text style={[s.para, { marginTop: 8 }]}>
          Nous restons à votre disposition pour toute question{soc.email ? ` (${soc.email})` : ""}.
        </Text>
        <Text style={s.para}>{content.closing}</Text>

        <View style={s.signature}>
          <Text style={s.bold}>{soc.name}</Text>
          {soc.signatoryName ? <Text>{soc.signatoryName}</Text> : null}
        </View>

        <View style={s.footer} fixed>
          <Text style={s.footerText}>{footer}</Text>
        </View>
      </Page>
    </Document>
  );
}

/** Rend le courrier en PDF (Buffer). */
export async function renderRevisionLetterPdf(data: RevisionLetterData): Promise<Buffer> {
  const element = React.createElement(RevisionLetterPdf, { data }) as unknown as ReactElement<DocumentProps>; // RevisionLetterPdf rend un <Document>
  return renderToBuffer(element);
}

/** Nom de fichier du courrier, ex. "revision-loyer_2026-01-01_Les_Pins_Lot_A1_Dupont.pdf". */
export function revisionLetterFileName(data: Pick<RevisionLetterData, "effectiveDate" | "propertyLabel" | "tenant">): string {
  const d = data.effectiveDate;
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return buildStorageFileName(["revision-loyer", iso, data.propertyLabel, data.tenant.name], "pdf", "revision-loyer");
}

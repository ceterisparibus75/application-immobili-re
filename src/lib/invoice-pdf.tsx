import { invoiceAdvance } from "./invoice-advance";
import { roundCents } from "./invoice-rounding";
import { registerFacturXFonts } from "./facturx-fonts";
import { BANK_TEXT_ERROR, unsafeInvoiceText } from "@/lib/bank-coordinates-detection";
import { Font, Document, Page, View, Text, Image, StyleSheet } from "@react-pdf/renderer";
import React from "react";
import { LEGAL_FORM_LABELS } from "@/lib/constants";
import { paymentText, shouldPrintLatePaymentPenalties } from "@/lib/late-payment-mentions";
import { buildInvoiceLegalMentions } from "@/lib/invoice-legal-mentions";
import { computeAccountSituation, formatEuro, formatQuantity, formatVatRate, issueDateLabel, lineQuantityAndUnitPrice, sanitizeSpaces, vatBreakdown } from "@/lib/invoice-pdf-format";

export type InvoicePdfData = {
  /** Lieu effectif justifié pour cette opération, jamais déduit de l’adresse de facturation. */
  verifiedServiceLocation?: { line1: string; postCode: string; city: string; countryCode: "FR" };
  invoiceNumber: string; invoiceType: string; issueDate: string; dueDate: string;
  periodStart?: string | null; periodEnd?: string | null;
  totalHT: number; totalVAT: number; totalTTC: number;
  previousBalance: number; isAvoir: boolean;
  society: {
    name: string; addressLine1?: string | null; postalCode?: string | null;
    city?: string | null; country?: string | null; phone?: string | null;
    siret?: string | null; vatNumber?: string | null; legalForm?: string | null;
    shareCapital?: number | null; bankName?: string | null;
    vatRegime?: string | null; legalMentions?: string | null;
    signatoryName?: string | null; logoSignedUrl?: string | null;
    iban?: string | null; bic?: string | null; email?: string | null;
  } | null;
  /** siren : SIREN du client (art. 242 nonies A ann. II CGI), imprimé s'il est connu. */
  tenant: { name: string; address?: string | null; email?: string | null; siren?: string | null };
  lotLabel?: string | null;
  lines: Array<{ label: string; lotNumber?: string | null; quantity?: number | null; unitPrice?: number | null; totalHT: number; vatRate: number; totalTTC: number }>;
  payments: Array<{ paidAt: string; method?: string | null; amount: number }>;
  creditNoteForNumber?: string | null;
  /** Date d'émission (ISO) de la facture d'origine d'un avoir. */
  creditNoteForDate?: string | null;
  /** Option pour la TVA sur les débits — aucune donnée en base : jamais renseignée à ce jour. */
  vatOnDebits?: boolean | null;
  note?: string | null;
  /** Type du bail (LeaseType) : conditionne les mentions de pénalités de retard. */
  reviewedPayment?: "professional" | "none" | "excluded";
  leaseType?: string | null;
};

export { shouldPrintLatePaymentPenalties };

/**
 * Période entièrement écoulée avant l'émission (facture d'un compte rendu
 * d'agence confirmé après sa période) : la période est imprimée comme date de
 * l'opération, distincte de la date d'émission (art. 242 nonies A, 10°,
 * annexe II du CGI). Un jour d'écart au moins, pour ignorer les fuseaux.
 */
export function operationPeriodBeforeIssue(periodEnd: string, issueDate: string): boolean {
  const end = new Date(periodEnd).getTime();
  const issue = new Date(issueDate).getTime();
  return Number.isFinite(end) && Number.isFinite(issue) && issue - end >= 24 * 60 * 60 * 1000;
}

function splitAddress(addr: string): [string, string] | null {
  const m = addr.match(/^(.*?)\s+(\d{5}\s*.+)$/);
  return m ? [m[1].trim(), m[2].trim()] : null;
}

const GRAY = "#6b7280";
const DARK = "#111827";
const BORDER = "#e5e7eb";
const LIGHT_BG = "#f9fafb";

const invoiceStyles = (regular: string, bold: string) => StyleSheet.create({
  page: { fontFamily: regular, fontSize: 10, color: DARK, paddingTop: 50, paddingBottom: 70, paddingHorizontal: 50 },
  logoContainer: { alignItems: "center", marginBottom: 12 },
  logo: { maxHeight: 96, maxWidth: 240 },
  headerRow: { flexDirection: "row", marginBottom: 24 },
  emitter: { flex: 1, paddingRight: 16 },
  recipientBox: { width: 180, padding: 12, position: "relative" },
  recipientCorner: { position: "absolute", fontSize: 10, color: "#d1d5db" },
  companyName: { fontSize: 12, fontFamily: bold, marginBottom: 2 },
  smallText: { fontSize: 8, color: GRAY, marginBottom: 1 },
  title: { fontSize: 15, fontFamily: bold, marginBottom: 4 },
  infoRow: { fontSize: 8.5, marginBottom: 2 },
  tableHeader: { flexDirection: "row", backgroundColor: LIGHT_BG, borderTopWidth: 1, borderBottomWidth: 1, borderColor: BORDER },
  tableRow: { flexDirection: "row", borderBottomWidth: 1, borderColor: BORDER },
  tableRowAlt: { flexDirection: "row", borderBottomWidth: 1, borderColor: BORDER, backgroundColor: "#fafafa" },
  colLabel: { flex: 1, padding: 5 },
  colQty: { width: 32, padding: 5, textAlign: "right" },
  colPU: { width: 68, padding: 5, textAlign: "right" },
  colHT: { width: 70, padding: 5, textAlign: "right" },
  colTVA: { width: 50, padding: 5, textAlign: "right" },
  colTTC: { width: 70, padding: 5, textAlign: "right" },
  thText: { fontSize: 8, fontFamily: bold },
  tdText: { fontSize: 8.5 },
  tdSubText: { fontSize: 7, color: GRAY },
  totalRow: { flexDirection: "row", justifyContent: "flex-end", marginTop: 1 },
  totalLabel: { width: 180, textAlign: "right", fontSize: 8.5, color: GRAY, paddingRight: 8 },
  totalValue: { width: 80, textAlign: "right", fontSize: 8.5 },
  totalLabelBold: { width: 100, textAlign: "right", fontSize: 9, fontFamily: bold, paddingRight: 8, paddingTop: 3, borderTopWidth: 1, borderColor: DARK },
  totalValueBold: { width: 80, textAlign: "right", fontSize: 9, fontFamily: bold, paddingTop: 3, borderTopWidth: 1, borderColor: DARK },
  paymentText: { fontSize: 8.5, color: "#059669" },
  accountRow: { flexDirection: "row", borderWidth: 1, borderColor: BORDER, marginTop: -1 },
  accountCellLeft: { flex: 1, padding: 6, fontSize: 8.5, borderRightWidth: 1, borderColor: BORDER },
  accountCellRight: { width: 100, padding: 6, fontSize: 8.5, textAlign: "right" },
  legal: { fontSize: 7, color: GRAY, marginTop: 12, lineHeight: 1.4 },
  bankSection: { marginTop: 8, fontSize: 8.5 },
  bankTitle: { fontFamily: bold, marginBottom: 2 },
  footer: { position: "absolute", bottom: 0, left: 40, right: 40, paddingTop: 5, paddingBottom: 10, borderTopWidth: 1, borderColor: BORDER },
  footerInfo: { fontSize: 7, color: GRAY, textAlign: "center", marginBottom: 3 },
  footerPage: { fontSize: 7, color: GRAY, textAlign: "center" },
});

// Formats français partagés (invoice-pdf-format.ts) : espaces insécables normalisées pour Helvetica.
const fmt = formatEuro;
// Conserver le prix et la quantité de calcul y compris pour un prix au millième.
const detailFormat = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 6 });
const unitFormat = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
function facturXDetail(line:InvoicePdfData["lines"][number], price:boolean) {
  const {quantity,unitPrice} = lineQuantityAndUnitPrice(line);
  return price ? sanitizeSpaces(unitFormat.format(unitPrice)) + " €" : sanitizeSpaces(detailFormat.format(quantity));
}
function fmtNum(v: number) { return sanitizeSpaces(new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(v)); }
function fmtDate(iso: string) { return new Date(iso).toLocaleDateString("fr-FR"); }

function typeTitle(invoiceType: string, isAvoir: boolean): string {
  if (isAvoir) return "AVOIR";
  if (invoiceType === "APPEL_LOYER") return "APPEL DE LOYER ET CHARGES";
  if (invoiceType === "QUITTANCE") return "QUITTANCE DE LOYER";
  if (invoiceType === "REGULARISATION_CHARGES") return "RÉGULARISATION DE CHARGES";
  if (invoiceType === "DEPOT_DE_GARANTIE") return "DÉPÔT DE GARANTIE";
  if (invoiceType === "REFACTURATION") return "REFACTURATION";
  return "FACTURE";
}

function TenantAddress({ address }: { address: string }) {
  const parts = splitAddress(address);
  if (!parts) return <Text style={{ fontSize: 8.5, color: GRAY }}>{address}</Text>;
  return (
    <>
      <Text style={{ fontSize: 8.5, color: GRAY }}>{parts[0]}</Text>
      <Text style={{ fontSize: 8.5, color: GRAY }}>{parts[1]}</Text>
    </>
  );
}

export function InvoicePdf({ data, facturX = false }: { data: InvoicePdfData; facturX?: boolean }) {
  const { regular, bold } = facturX ? registerFacturXFonts(Font) : { regular: "Helvetica", bold: "Helvetica-Bold" };
  const s = invoiceStyles(regular, bold);
  const payment = paymentText(data);
  if (unsafeInvoiceText(data)) throw new Error(BANK_TEXT_ERROR);
  const soc = data.society;
  const advance = facturX ? invoiceAdvance(data) : 0;
  const paid = data.payments.reduce((sum, p) => sum + p.amount, 0);
  // Un avoir se SOUSTRAIT du solde du compte locataire, il ne s'y ajoute pas.
  // On force le signe à partir d'isAvoir — la BDD stocke parfois totalTTC
  // positif pour les avoirs (cf. getCreditNoteAmount).
  const mentions = buildInvoiceLegalMentions(data);
  const situation = computeAccountSituation(data);

  // Mention légale : "{Forme juridique} au capital de {montant} €"
  const _noFormLabel = soc?.legalForm === "AUTRE" || soc?.legalForm === "PERSONNE_PHYSIQUE";
  const legalFormLabel = (!_noFormLabel && soc?.legalForm) ? (LEGAL_FORM_LABELS[soc.legalForm] ?? soc.legalForm) : null;
  const capitalMention = legalFormLabel && soc?.shareCapital
    ? legalFormLabel + " au capital de " + fmtNum(soc.shareCapital) + "\u20AC"
    : legalFormLabel
      ? legalFormLabel
      : soc?.shareCapital
        ? "Capital social : " + fmtNum(soc.shareCapital) + "\u20AC"
        : null;

  const footerParts = [
    soc?.addressLine1 ? soc.addressLine1 + ([soc.postalCode, soc.city].filter(Boolean).length > 0 ? ", " + [soc.postalCode, soc.city].filter(Boolean).join(" ") : "") : null,
    capitalMention,
    soc?.siret ? "SIRET : " + soc.siret : null,
    soc?.email ?? null,
  ].filter((p): p is string => p !== null && p !== undefined && p !== "");

  return (
    <Document>
      <Page size="A4" style={s.page}>
        {soc?.logoSignedUrl ? (
          <View style={s.logoContainer}>
            {/* eslint-disable-next-line jsx-a11y/alt-text */}
            <Image src={soc.logoSignedUrl} style={s.logo} />
          </View>
        ) : null}

        <View style={s.headerRow}>
          <View style={s.emitter}>
            <Text style={s.companyName}>{soc?.name ?? "---"}</Text>
            {soc?.addressLine1 ? <Text style={s.smallText}>{soc.addressLine1}, {[soc.postalCode, soc.city].filter(Boolean).join(" ")}</Text> : null}
            {soc?.phone ? <Text style={s.smallText}>Tél. : {soc.phone}</Text> : null}
            {legalFormLabel && soc?.shareCapital ? (
              <Text style={s.smallText}>{legalFormLabel} au capital de {fmtNum(soc.shareCapital)}{"€"}</Text>
            ) : legalFormLabel ? (
              <Text style={s.smallText}>{legalFormLabel}</Text>
            ) : soc?.shareCapital ? (
              <Text style={s.smallText}>Capital social : {fmtNum(soc.shareCapital)}{"€"}</Text>
            ) : null}
            {soc?.siret ? <Text style={s.smallText}>SIRET : {soc.siret}</Text> : null}
            {soc?.vatNumber ? <Text style={s.smallText}>N° TVA : {soc.vatNumber}</Text> : null}
          </View>
          <View style={s.recipientBox}>
            <Text style={[s.recipientCorner, { top: 2, left: 2 }]}>+</Text>
            <Text style={[s.recipientCorner, { top: 2, right: 2 }]}>+</Text>
            <Text style={[s.recipientCorner, { bottom: 2, left: 2 }]}>+</Text>
            <Text style={[s.recipientCorner, { bottom: 2, right: 2 }]}>+</Text>
            <Text style={{ fontSize: 9, fontFamily: bold, marginBottom: 3 }}>{data.tenant.name}</Text>
            {data.tenant.address
              ? <TenantAddress address={data.tenant.address} />
              : <Text style={{ fontSize: 8, color: "#9ca3af" }}>{data.tenant.email ?? "Adresse non renseignée"}</Text>
            }
            {mentions.buyerSiren ? <Text style={{ fontSize: 8, color: GRAY, marginTop: 2 }}>SIREN : {mentions.buyerSiren}</Text> : null}
          </View>
        </View>

        <Text style={s.title}>{typeTitle(data.invoiceType, data.isAvoir)}</Text>
        <Text style={s.infoRow}>{data.isAvoir ? "Avoir" : "Facture"} n° {data.invoiceNumber}   {issueDateLabel(data.isAvoir)} : {fmtDate(data.issueDate)}</Text>
        {data.isAvoir ? null : <Text style={s.infoRow}>{"Date d'échéance : "}{fmtDate(data.dueDate)}</Text>}
        {data.verifiedServiceLocation ? <Text style={s.infoRow}>Lieu de prestation : {data.verifiedServiceLocation.line1}, {data.verifiedServiceLocation.postCode} {data.verifiedServiceLocation.city} ({data.verifiedServiceLocation.countryCode})</Text> : null}
        {data.periodStart && data.periodEnd
          ? <Text style={s.infoRow}>
              {operationPeriodBeforeIssue(data.periodEnd, data.issueDate)
                ? `Date de l'opération : période du ${fmtDate(data.periodStart)} au ${fmtDate(data.periodEnd)}.`
                : `Période du ${fmtDate(data.periodStart)} au ${fmtDate(data.periodEnd)}.`}
            </Text>
          : null}
        {mentions.originInvoice ? <Text style={s.infoRow}>{mentions.originInvoice}</Text> : null}
        {mentions.operationCategory ? <Text style={s.infoRow}>{"Catégorie de l'opération : "}{mentions.operationCategory.toLowerCase()}</Text> : null}
        {mentions.vatOnDebits ? <Text style={s.infoRow}>{mentions.vatOnDebits}</Text> : null}
        {data.lotLabel ? <Text style={[s.infoRow, { marginTop: 2 }]}>Lot(s) : {data.lotLabel}</Text> : null}

        <View style={{ marginTop: 10, marginBottom: 4 }}>
          <View style={s.tableHeader}>
            <Text style={[s.colLabel, s.thText]}>Libellé</Text>
            <Text style={[s.colQty, s.thText]}>Qté</Text>
            <Text style={[s.colPU, s.thText]}>P.U. HT</Text>
            <Text style={[s.colHT, s.thText]}>Total HT</Text>
            <Text style={[s.colTVA, s.thText]}>TVA</Text>
            <Text style={[s.colTTC, s.thText]}>TTC</Text>
          </View>
          {data.lines.map((line, i) => (
            <View key={i} style={i % 2 === 0 ? s.tableRow : s.tableRowAlt}>
              <View style={s.colLabel}>
                <Text style={s.tdText}>{line.label}</Text>
              </View>
              <Text style={[s.colQty, s.tdText]}>{facturX ? facturXDetail(line,false) : formatQuantity(lineQuantityAndUnitPrice(line).quantity)}</Text>
              <Text style={[s.colPU, s.tdText]}>{facturX ? facturXDetail(line,true) : fmt(lineQuantityAndUnitPrice(line).unitPrice)}</Text>
              <Text style={[s.colHT, s.tdText]}>{fmt(line.totalHT)}</Text>
              <Text style={[s.colTVA, s.tdText, { color: GRAY }]}>{formatVatRate(line.vatRate)}</Text>
              <Text style={[s.colTTC, s.tdText]}>{fmt(line.totalTTC)}</Text>
            </View>
          ))}
        </View>

        <View style={{ marginTop: 4, marginBottom: 10 }}>
          <View style={s.totalRow}><Text style={s.totalLabel}>Total HT</Text><Text style={s.totalValue}>{fmt(data.totalHT)}</Text></View>
          {Math.abs(data.totalVAT) > 0.001
            ? vatBreakdown(data.lines).map((b) => (
                <View key={b.rate} style={s.totalRow}>
                  <Text style={s.totalLabel}>{`TVA ${formatVatRate(b.rate)} sur ${fmt(b.baseHT)} HT`}</Text>
                  <Text style={s.totalValue}>{fmt(b.vat)}</Text>
                </View>
              ))
            : null}
          <View style={s.totalRow}><Text style={s.totalLabelBold}>TOTAL TTC</Text><Text style={s.totalValueBold}>{fmt(data.totalTTC)}</Text></View>
        </View>

        {facturX && !data.isAvoir && advance > 0 && (
          <View style={s.totalRow}>
            <Text style={s.totalLabel}>Déjà réglé à l’émission</Text>
            <Text style={s.totalValue}>{fmt(advance)}</Text>
          </View>
        )}
        {facturX && !data.isAvoir && (
          <View style={s.totalRow}>
            <Text style={s.totalLabel}>Net de cette facture à l’émission</Text>
            <Text style={s.totalValue}>{fmt(roundCents(data.totalTTC - advance))}</Text>
          </View>
        )}

        {!facturX && paid > 0.001 ? (
          <View style={{ marginBottom: 8 }}>
            {data.payments.map((p, i) => (
              <View key={i} style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 2 }}>
                <Text style={s.paymentText}>Règlement le {fmtDate(p.paidAt)}{p.method ? " (" + p.method + ")" : ""}</Text>
                <Text style={s.paymentText}>{p.amount < 0 ? "+" : "-"} {fmt(Math.abs(p.amount))}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {!facturX && data.invoiceType !== "QUITTANCE" && (
          <View>
            <Text style={{ fontSize: 9, fontFamily: bold, marginTop: 12, marginBottom: 4 }}>Situation de compte</Text>
            <Text style={{ fontSize: 8, color: GRAY, marginBottom: 6 }}>
              {situation.explanation}
            </Text>
            <View style={{ marginBottom: 12 }}>
              <View style={s.accountRow}><Text style={s.accountCellLeft}>Solde précédent</Text><Text style={s.accountCellRight}>{fmt(data.previousBalance)}</Text></View>
              <View style={s.accountRow}>
                <Text style={[s.accountCellLeft, { fontFamily: bold }]}>
                  {situation.label}
                  {situation.showDueDate ? " " + fmtDate(data.dueDate) : ""}
                </Text>
                <Text style={[s.accountCellRight, { fontFamily: bold }]}>{fmt(situation.displayAmount)}</Text>
              </View>
            </View>
          </View>
        )}

        {data.note ? (
          <View style={{ marginTop: 10, marginBottom: 8, padding: 8, borderWidth: 1, borderColor: BORDER, borderRadius: 3 }}>
            <Text style={{ fontSize: 8, fontFamily: bold, color: GRAY, marginBottom: 3 }}>Note</Text>
            <Text style={{ fontSize: 8.5, lineHeight: 1.4 }}>{data.note}</Text>
          </View>
        ) : null}

        <View style={s.legal}>
          {soc?.vatRegime === "FRANCHISE" ? <Text style={{ fontFamily: bold, marginBottom: 2 }}>TVA non applicable - art. 293 B du CGI</Text> : null}
          {mentions.exemption ? <Text style={{ fontFamily: bold, marginBottom: 2 }}>{mentions.exemption}</Text> : null}
          {payment ? <Text>{payment}</Text> : null}
          {soc?.legalMentions ? <Text style={{ marginTop: 3 }}>{soc.legalMentions}</Text> : null}
        </View>

        <View style={{ alignItems: "flex-end", flexDirection: "column", marginTop: 12, marginBottom: 10 }}>
          <Text style={{ fontSize: 8.5 }}>Fait à {soc?.city ?? "---"}, le {fmtDate(data.issueDate)}</Text>
          {soc?.signatoryName ? <Text style={{ fontSize: 8.5, marginTop: 2 }}>{soc.signatoryName}, pour {soc?.name}</Text> : null}
        </View>

        {(soc?.bankName || soc?.iban || soc?.bic) ? (
          <View style={s.bankSection}>
            <Text style={s.bankTitle}>Coordonnées bancaires</Text>
            {soc.bankName ? <Text>Banque : {soc.bankName}</Text> : null}
            {soc.iban ? <Text>IBAN : {soc.iban}</Text> : null}
            {soc.bic ? <Text>BIC : {soc.bic}</Text> : null}
          </View>
        ) : null}

        <View style={s.footer} fixed>
          {footerParts.length > 0 ? <Text style={s.footerInfo}>{footerParts.join("  |  ")}</Text> : null}
          <Text style={s.footerPage} render={({ pageNumber, totalPages }: { pageNumber: number; totalPages: number }) => pageNumber + " / " + totalPages} />
        </View>
      </Page>
    </Document>
  );
}

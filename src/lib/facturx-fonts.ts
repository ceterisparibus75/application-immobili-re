import { Font } from "@react-pdf/renderer";
import fonts from "../../assets/facturx/liberation-sans.json";

// TTF inchangés de pdfjs-dist 5.4.296 (standard_fonts), SIL OFL 1.1.
// Les données voyagent avec le module, sans URL distante ni fichier à monter.
const facturXFonts = {
  regular: "MyGestiaLiberationSans",
  bold: "MyGestiaLiberationSansBold",
} as const;

export function registerFacturXFonts(store: typeof Font = Font) {
  const registered = new Set(store.getRegisteredFontFamilies());
  if (!registered.has(facturXFonts.regular)) {
    store.register({ family: facturXFonts.regular, src: fonts.Regular });
  }
  if (!registered.has(facturXFonts.bold)) {
    store.register({ family: facturXFonts.bold, src: fonts.Bold });
  }
  return facturXFonts;
}

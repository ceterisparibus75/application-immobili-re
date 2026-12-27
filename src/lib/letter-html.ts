import { escapeHtml } from "./escape-html";

// Seules ces balises littérales, sans attribut, peuvent produire du balisage.
// Tout autre chevron ouvrant est rendu comme texte, même pour les modèles historiques.
export function formatLetterHtml(input: unknown): string {
  if (typeof input !== "string") return "";
  return input.replace(/<\/?(?:p|ul|ol|li|strong|em|b|i|u)>|<br\s*\/?>|</gi,
    token => token === "<" ? "&lt;" : token.toLowerCase());
}

export function previewHtml(body: string, values: Record<string, string>, grouped: boolean, tenantKeys: string[]) {
  return formatLetterHtml(body).replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (grouped && tenantKeys.includes(key)) return '<span class="text-muted-foreground italic">[par locataire]</span>';
    const value = Object.hasOwn(values, key) && values[key];
    return value ? '<strong class="text-primary">' + escapeHtml(value) + '</strong>'
      : '<span class="text-muted-foreground italic">[' + key + ']</span>';
  });
}

// Certains modèles donnent un objet plus précis que leur titre générique.
export function hasLetterSubject(body: string): boolean {
  return /^\s*<p>\s*Objet\s*:\s*(?:<strong>\s*)?[^\s<]/i.test(body);
}

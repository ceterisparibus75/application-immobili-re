import { toCents } from "./money-cents";

export type Supplement = { label: string; amount: string };

export function parseSupplement(value: string) {
  const clean = value.trim().replace(",", ".");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(clean)) return 0;
  return toCents(Number(clean));
}

export function splitBalance(amount: number, invoices: number[], extras: Supplement[]) {
  const billed = invoices.reduce((sum, n) => sum + toCents(n), 0);
  const added = extras.reduce((sum, row) => sum + parseSupplement(row.amount), 0);
  const remaining = -toCents(amount) - billed - added;
  const valid = amount < 0 && invoices.length > 0 && invoices.every(n => toCents(n) > 0)
    && extras.every(row => row.label.trim().length >= 3 && parseSupplement(row.amount) > 0)
    && remaining === 0;
  return { billed, added, remaining, valid };
}

type Line = { account: { code: string; label: string }; debit: number; credit: number };
export function supplierEntry(lines: Line[]) {
  const bank = lines.find(l => l.account.code.startsWith("512"));
  const supplier = lines.find(l => /^(401|F)/.test(l.account.code));
  if (lines.length !== 2 || !bank || !supplier || bank.debit !== 0 || supplier.credit !== 0
    || toCents(bank.credit) <= 0 || toCents(bank.credit) !== toCents(supplier.debit)) return null;
  return { cents: toCents(bank.credit), bank: bank.account.label, supplier: supplier.account.label };
}

export function matchesSearch(query: string, fields: (string | null)[], amount: number) {
  const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s/g,"");
  const needle = normalize(query);
  return fields.some(field => normalize(field ?? "").includes(needle)) ||
    Math.abs(amount).toFixed(2).includes(needle.replace(",", ".").replace(/^[+-]/, ""));
}

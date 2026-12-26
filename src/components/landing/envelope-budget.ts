export const emptyPackage = { quota: "", fee: "", overage: "", setup: "0", next: "" };
export type EnvelopePackage = typeof emptyPackage;

function amount(value: string, decimals = 2) {
  const clean = value.trim().replace(",", ".");
  return (decimals === 2 ? /^\d{1,8}(?:\.\d{1,2})?$/ : /^\d{1,5}(?:\.\d{1,4})?$/).test(clean)
    ? Math.round(Number(clean) * 10 ** decimals)
    : NaN;
}

// Coût en centimes HT. Au renouvellement, le contingent repart à zéro, sans report.
export function packageBudget(monthly: number, details: EnvelopePackage) {
  const { quota, fee, overage, setup, next } = details;
  if (
    !Number.isInteger(monthly) ||
    monthly < 1 ||
    monthly > 100000 ||
    !/^\d{1,7}$/.test(quota) ||
    (next !== "" && (!/^\d{1,6}$/.test(next) || Number(next) > 100000))
  )
    return null;
  const fixed = amount(fee),
    excess = amount(overage, 4),
    initial = amount(setup);
  if (![fixed, excess, initial].every(Number.isFinite)) return null;
  function year(volume: number, start: number) {
    const used = volume * 12;
    const extra = Math.max(0, used - Number(quota));
    const surcharge = Math.round((extra * excess) / 100);
    return { used, extra, surcharge, cents: fixed + start + surcharge };
  }
  const first = year(monthly, initial);
  const second = year(next === "" ? monthly : Number(next), 0);
  return { first, second, initial, total: first.cents + second.cents };
}

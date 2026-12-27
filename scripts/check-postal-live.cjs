// Validation de livraison, sans création de session ni de pli.
const e = process.env;
async function check() {
  if (
    e.VERCEL_ENV !== "production" ||
    !/^(sk|rk)_live_/.test(e.STRIPE_SECRET_KEY) ||
    !/^whsec_/.test(e.STRIPE_WEBHOOK_SECRET) ||
    e.STRIPE_POSTAL_TAX_CODE !== "txcd_20090028" ||
    !e.CRON_SECRET ||
    !e.SUPABASE_SERVICE_ROLE_KEY ||
    !e.NEXT_PUBLIC_SUPABASE_URL ||
    !e.AUTH_URL?.startsWith("https://")
  )
    throw Error("Configuration postale Stripe ou stockage incomplète");
  for (const [region, rate] of [
    ["FR", 20],
    ["RE", 8.5],
  ]) {
    const id = e["POSTAL_VAT_" + region];
    if (!/^txr_[A-Za-z0-9]+$/.test(id)) throw Error("Taux absent");
    const res = await fetch("https://api.stripe.com/v1/tax_rates/" + id, {
      headers: { Authorization: "Bearer " + e.STRIPE_SECRET_KEY },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw Error("Lecture taux Stripe " + res.status);
    const t = await res.json();
    if (
      !t.active ||
      !t.livemode ||
      t.inclusive ||
      t.percentage !== rate ||
      t.country !== region
    )
      throw Error("Taux Stripe inadapté " + region);
    console.log("POSTAL TVA", region, rate, "HT actif");
  }
  if (!/^live_\S+$/.test(e.MYSENDINGBOX_API_KEY?.trim()))
    throw Error("Clé MySendingBox réelle absente");
  for (const postage_type of ["ecopli", "lrar"]) {
    const res = await fetch("https://api.mysendingbox.fr/letters/price", {
      method: "POST",
      headers: {
        Authorization:
          "Basic " +
          Buffer.from(e.MYSENDINGBOX_API_KEY.trim() + ":").toString("base64"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        channel: "paper",
        postage_type,
        page_count: 1,
        color: "bw",
        both_sides: true,
        address_placement: "insert_blank_page",
        manage_returned_mail: true,
        to: { address_country: "France" },
      }),
      redirect: "error",
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) throw Error("Devis MySendingBox " + res.status);
    const d = await res.json();
    if (!Number.isFinite(d.total) || d.total <= 0)
      throw Error("Devis invalide");
    console.log("POSTAL devis", postage_type, d.total);
  }
  if (e.MYSENDINGBOX_LIVE_ENABLED !== "true") throw Error("Envoi non activé");
  console.log("POSTAL contrôles réussis");
}
check().catch((err) => {
  console.error("POSTAL", err.message);
  process.exitCode = 1;
});

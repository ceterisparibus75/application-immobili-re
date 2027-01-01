// Configuration exclusivement serveur. Les options de recette ne créent aucun droit.
function localFixture() {
  return !process.env.VERCEL &&
    /^http:\/\/(localhost|127\.0\.0\.1):\d{1,5}$/.test(process.env.AUTH_URL ?? "") &&
    /^postgresql:\/\/localhost\/fictif_baux\?host=%2F(private%2F)?tmp%2F[a-zA-Z0-9._%-]+&port=56972$/.test(process.env.DATABASE_URL ?? "");
}

export function journalEnabled() {
  return process.env.MYGESTIA_G04_JOURNAL === "fictif" && localFixture();
}

export function splitStorageEnabled() {
  return process.env.MYGESTIA_V11_ENREGISTREMENT === "fictif" && localFixture();
}

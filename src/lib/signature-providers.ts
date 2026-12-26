import { z } from "zod";

// Cette interface qualifie le compte du client. L'envoi et l'archivage historiques
// restent rattachés au prestataire et à l'émetteur de l'enveloppe d'origine.
export interface SignatureProvider {
  id: string;
  label: string;
  mode: "sandbox" | "production";
  authorize(state: string): string;
  identify(
    code: string,
    expected: string,
  ): Promise<{ accountId: string; label: string; userId: string; baseUri: string }>;
}
const profile = z.object({
  sub: z.string().uuid(),
  accounts: z.array(
    z.object({
      account_id: z.string().uuid(),
      account_name: z.string().trim().min(1).max(256),
      base_uri: z.string().url(),
    }),
  ),
});
const authToken = z.object({ access_token: z.string().min(1).max(32768) });
export const callbackPath = "/api/signatures/docusign/callback";

export function docusignAccountProvider(origin: string): SignatureProvider | null {
  const mode = process.env.MYGESTIA_DOCUSIGN_ACCOUNT_MODE;
  const client = process.env.MYGESTIA_DOCUSIGN_ACCOUNT_CLIENT;
  const secret = process.env.MYGESTIA_DOCUSIGN_ACCOUNT_SECRET;
  if (!client || !secret || !z.string().uuid().safeParse(client).success) return null;
  const production = process.env.VERCEL_ENV === "production";
  if (mode !== (production ? "production" : "sandbox")) return null;
  const endpoint = production ? "https://account.docusign.com" : "https://account-d.docusign.com";
  const originUrl = new URL(origin);
  if (
    originUrl.protocol !== "https:" &&
    (production || !["localhost", "127.0.0.1"].includes(originUrl.hostname))
  )
    return null;
  const callback = new URL(callbackPath, originUrl).href;
  return {
    id: "docusign",
    label: "DocuSign",
    mode: production ? "production" : "sandbox",
    authorize(state) {
      const params = new URLSearchParams({
        response_type: "code",
        scope: "signature",
        client_id: client,
        redirect_uri: callback,
        state,
      });
      return endpoint + "/oauth/auth?" + params.toString();
    },
    async identify(code, expected) {
      const token = await fetch(endpoint + "/oauth/token", {
        method: "POST",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization: "Basic " + Buffer.from(client + ":" + secret).toString("base64"),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: callback }),
      });
      if (!token.ok) throw Error("Autorisation indisponible");
      const { access_token } = authToken.parse(await token.json());
      const info = await fetch(endpoint + "/oauth/userinfo", {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: { Authorization: "Bearer " + access_token },
      });
      if (!info.ok) throw Error("Profil indisponible");
      const { accounts, sub } = profile.parse(await info.json());
      const account = accounts.find((a) => a.account_id.toLowerCase() === expected.toLowerCase());
      if (
        !account ||
        !(
          production
            ? /^https:\/\/(?!demo\.)[a-z\d-]+\.docusign\.net\/?$/
            : /^https:\/\/demo\.docusign\.net\/?$/
        ).test(account.base_uri)
      )
        throw Error("Compte inattendu");
      return {
        accountId: account.account_id,
        label: account.account_name,
        userId: sub,
        baseUri: account.base_uri,
      };
    },
  };
}

const providers: Record<string, (origin: string) => SignatureProvider | null> = {
  docusign: docusignAccountProvider,
};
export function accountProvider(id: string, origin: string) {
  return Object.hasOwn(providers, id) ? providers[id](origin) : null;
}

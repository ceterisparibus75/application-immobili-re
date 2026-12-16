import { lookup as dnsLookup } from "dns";
import { isIP } from "net";

/**
 * Protection SSRF des webhooks.
 *
 * Une URL de webhook est acceptée seulement si :
 * - elle est en `https:`, sans identifiants (`user:pass@`), sur le port 443 ;
 * - son hôte n'est ni `localhost`, ni un nom interne (`.local`, `.internal`,
 *   `.localhost`, `.lan`, `.home.arpa`, nom sans point), ni une adresse IP littérale ;
 * - TOUTES les adresses que son nom résout sont publiques (aucune plage privée,
 *   de bouclage, lien-local — dont les métadonnées cloud 169.254.169.254 —,
 *   CGNAT, multidiffusion, réservée, ni leurs équivalents IPv6 et IPv4 mappés).
 *
 * Le contrôle DNS est refait à CHAQUE livraison, au moment même de la
 * connexion (`safeLookup`, passé à `https.request`) : un nom qui se met à
 * pointer vers une adresse interne après l'enregistrement (rebinding) est
 * refusé, et la connexion se fait vers l'adresse vérifiée.
 */

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp"];

export function checkWebhookUrlSyntax(raw: string): UrlCheck {
  if (typeof raw !== "string" || raw.length === 0) return { ok: false, reason: "L'URL est obligatoire." };
  if (raw.length > 2048) return { ok: false, reason: "L'URL dépasse 2 048 caractères." };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "L'URL n'est pas valide." };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "L'URL doit commencer par https://." };
  if (url.username || url.password) return { ok: false, reason: "L'URL ne doit pas contenir d'identifiants." };
  if (url.port && url.port !== "443") return { ok: false, reason: "Seul le port 443 (HTTPS standard) est accepté." };

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const bareHost = host.replace(/^\[|\]$/g, "");
  if (isIP(bareHost)) return { ok: false, reason: "Indiquez un nom de domaine public, pas une adresse IP." };
  if (host === "localhost" || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
    return { ok: false, reason: "L'URL désigne une adresse interne : indiquez un nom de domaine public." };
  }
  if (!host.includes(".")) return { ok: false, reason: "Indiquez un nom de domaine complet (ex. hooks.exemple.fr)." };
  return { ok: true, url };
}

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

const BLOCKED_IPV4_CIDRS: Array<[string, number]> = [
  ["0.0.0.0", 8], // « ce réseau »
  ["10.0.0.0", 8], // privé
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // bouclage
  ["169.254.0.0", 16], // lien-local, métadonnées cloud (169.254.169.254)
  ["172.16.0.0", 12], // privé
  ["192.0.0.0", 24], // IETF
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // relais 6to4
  ["192.168.0.0", 16], // privé
  ["198.18.0.0", 15], // tests de performance
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multidiffusion
  ["240.0.0.0", 4], // réservé + diffusion 255.255.255.255
];

function isBlockedIpv4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  return BLOCKED_IPV4_CIDRS.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (value & mask) === (ipv4ToInt(base) & mask);
  });
}

/** Développe une adresse IPv6 en 8 groupes de 16 bits (null si illisible). */
function expandIpv6(ip: string): number[] | null {
  let address = ip.toLowerCase().split("%")[0];
  // Partie IPv4 finale (ex. ::ffff:10.0.0.1) → deux groupes hexadécimaux.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (v4) {
    if (isIP(v4[1]) !== 4) return null;
    const n = ipv4ToInt(v4[1]);
    address = address.slice(0, -v4[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

function isBlockedIpv6(ip: string): boolean {
  const g = expandIpv6(ip);
  if (!g) return true; // illisible → refusé
  const allZeroUntil = (n: number) => g.slice(0, n).every((x) => x === 0);
  // :: (non spécifiée) et ::1 (bouclage)
  if (allZeroUntil(7) && (g[7] === 0 || g[7] === 1)) return true;
  // IPv4 mappée (::ffff:a.b.c.d) ou compatible (::a.b.c.d) → règle IPv4
  if (allZeroUntil(5) && (g[5] === 0xffff || g[5] === 0)) {
    const v4 = `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
    return isBlockedIpv4(v4);
  }
  // NAT64 (64:ff9b::/96) → règle IPv4 de l'adresse incluse
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    return isBlockedIpv4(`${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`);
  }
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 lien-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (obsolète)
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multidiffusion
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x2002) return true; // 6to4 (peut encapsuler une IPv4 privée)
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo
  if (g[0] === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return true; // 100::/64 rejet
  return false;
}

/** Vrai si l'adresse IP n'est PAS joignable publiquement (ou illisible). */
export function isPrivateOrReservedIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isBlockedIpv4(ip);
  if (family === 6) return isBlockedIpv6(ip);
  return true;
}

type LookupAll = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const defaultLookupAll: LookupAll = (hostname) =>
  new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => (err ? reject(err) : resolve(addresses)));
  });

/**
 * Contrôle complet d'une URL de webhook (syntaxe + résolution DNS). Utilisé à
 * l'enregistrement ; la livraison refait le contrôle à la connexion.
 */
export async function checkWebhookUrl(raw: string, lookupAll: LookupAll = defaultLookupAll): Promise<UrlCheck> {
  const syntax = checkWebhookUrlSyntax(raw);
  if (!syntax.ok) return syntax;
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookupAll(syntax.url.hostname);
  } catch {
    return { ok: false, reason: "Le nom de domaine de l'URL ne se résout pas." };
  }
  if (addresses.length === 0) return { ok: false, reason: "Le nom de domaine de l'URL ne se résout pas." };
  if (addresses.some((a) => isPrivateOrReservedIp(a.address))) {
    return { ok: false, reason: "L'URL désigne une adresse interne ou privée : elle est refusée." };
  }
  return syntax;
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | Array<{ address: string; family: number }>, family?: number) => void;

/**
 * Fonction `lookup` pour `https.request` : résout le nom, refuse la connexion si
 * UNE des adresses est interne, sinon se connecte à l'adresse vérifiée.
 */
export function createSafeLookup(lookupAll: LookupAll = defaultLookupAll) {
  return (hostname: string, options: { all?: boolean } | number | undefined, callback: LookupCallback) => {
    lookupAll(hostname).then(
      (addresses) => {
        if (addresses.length === 0 || addresses.some((a) => isPrivateOrReservedIp(a.address))) {
          const error = Object.assign(new Error("Adresse de destination interne ou privée refusée"), { code: "EBLOCKED" });
          callback(error, "", 4);
          return;
        }
        const wantsAll = typeof options === "object" && options?.all;
        if (wantsAll) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      },
      (err: NodeJS.ErrnoException) => callback(err, "", 4)
    );
  };
}

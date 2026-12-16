// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { checkWebhookUrl, checkWebhookUrlSyntax, createSafeLookup, isPrivateOrReservedIp } from "./url-safety";

const resolvesTo = (...addresses: string[]) =>
  vi.fn(async () => addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));

describe("checkWebhookUrlSyntax — SSRF", () => {
  it.each([
    ["http://hooks.exemple.fr/x", "https://"],
    ["ftp://hooks.exemple.fr/x", "https://"],
    ["https://user:pass@hooks.exemple.fr/x", "identifiants"],
    ["https://hooks.exemple.fr:8080/x", "port 443"],
    ["https://localhost/x", "interne"],
    ["https://LOCALHOST./x", "interne"],
    ["https://api.localhost/x", "interne"],
    ["https://imprimante.local/x", "interne"],
    ["https://metadata.google.internal/computeMetadata/v1", "interne"],
    ["https://127.0.0.1/x", "adresse IP"],
    ["https://169.254.169.254/latest/meta-data/", "adresse IP"],
    ["https://10.0.0.1/x", "adresse IP"],
    ["https://[::1]/x", "adresse IP"],
    ["https://[fd00::1]/x", "adresse IP"],
    ["https://2130706433/x", "adresse IP"], // 127.0.0.1 en décimal
    ["https://0x7f.1/x", "adresse IP"], // 127.0.0.1 en hexadécimal
    ["https://intranet/x", "domaine complet"],
    ["pas une url", "pas valide"],
    ["", "obligatoire"],
  ])("%s refusée (%s)", (url, fragment) => {
    const result = checkWebhookUrlSyntax(url);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain(fragment);
  });

  it("refuse une URL de plus de 2 048 caractères", () => {
    expect(checkWebhookUrlSyntax(`https://hooks.exemple.fr/${"a".repeat(2100)}`).ok).toBe(false);
  });

  it.each(["https://hooks.exemple.fr/mygestia", "https://hooks.exemple.fr:443/x?y=1"])("%s acceptée", (url) => {
    expect(checkWebhookUrlSyntax(url).ok).toBe(true);
  });
});

describe("isPrivateOrReservedIp", () => {
  it.each([
    "127.0.0.1", "127.255.255.254", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1",
    "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1",
    "::", "::1", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::ffff:a9fe:a9fe",
    "64:ff9b::a9fe:a9fe", "2002:7f00:1::", "2001:db8::1", "pas-une-ip",
  ])("%s est interne ou réservée", (ip) => {
    expect(isPrivateOrReservedIp(ip)).toBe(true);
  });

  it.each(["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "%s est publique",
    (ip) => {
      expect(isPrivateOrReservedIp(ip)).toBe(false);
    }
  );
});

describe("checkWebhookUrl — résolution DNS", () => {
  it("accepte un nom qui ne résout que vers des adresses publiques", async () => {
    const result = await checkWebhookUrl("https://hooks.exemple.fr/x", resolvesTo("93.184.216.34", "2606:4700::1"));
    expect(result.ok).toBe(true);
  });

  it("refuse un nom public qui résout vers une adresse privée (DNS piégé)", async () => {
    const result = await checkWebhookUrl("https://piege.exemple.fr/x", resolvesTo("93.184.216.34", "10.0.0.5"));
    expect(result).toEqual({ ok: false, reason: expect.stringContaining("interne ou privée") });
  });

  it("refuse un nom qui résout vers les métadonnées cloud", async () => {
    const result = await checkWebhookUrl("https://meta.exemple.fr/x", resolvesTo("169.254.169.254"));
    expect(result.ok).toBe(false);
  });

  it("refuse un nom qui ne se résout pas", async () => {
    const result = await checkWebhookUrl("https://inexistant.exemple.fr/x", vi.fn(async () => { throw new Error("ENOTFOUND"); }));
    expect(result).toEqual({ ok: false, reason: expect.stringContaining("ne se résout pas") });
  });

  it("ne résout pas une URL syntaxiquement refusée", async () => {
    const lookup = resolvesTo("93.184.216.34");
    expect((await checkWebhookUrl("http://hooks.exemple.fr/x", lookup)).ok).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("createSafeLookup — contrôle à la connexion (anti-rebinding)", () => {
  it("refuse la connexion si le nom résout désormais vers une adresse interne", async () => {
    const lookup = createSafeLookup(resolvesTo("127.0.0.1"));
    const error = await new Promise<NodeJS.ErrnoException | null>((resolve) => lookup("hooks.exemple.fr", {}, (err) => resolve(err)));
    expect(error?.code).toBe("EBLOCKED");
  });

  it("se connecte à l'adresse vérifiée", async () => {
    const lookup = createSafeLookup(resolvesTo("93.184.216.34"));
    const result = await new Promise<{ err: unknown; address: unknown }>((resolve) =>
      lookup("hooks.exemple.fr", {}, (err, address) => resolve({ err, address }))
    );
    expect(result).toEqual({ err: null, address: "93.184.216.34" });
  });

  it("rend toutes les adresses quand la connexion les demande (all: true)", async () => {
    const lookup = createSafeLookup(resolvesTo("93.184.216.34", "2606:4700::1"));
    const result = await new Promise<unknown>((resolve) => lookup("hooks.exemple.fr", { all: true }, (_err, address) => resolve(address)));
    expect(result).toHaveLength(2);
  });
});

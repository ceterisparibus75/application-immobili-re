// @vitest-environment node
vi.mock("@/lib/env", () => ({
  env: { ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") },
}));
import { describe, it, expect, vi, afterEach } from "vitest";
import { createHash } from "node:crypto";
import {
  config,
  providers,
  exchange,
  authorization,
  hash,
  download,
  list,
  upload,
  nonce,
  type Provider,
} from "./providers";
import { compare, eligible, type FileRef, decode, keyFor } from "./sync";
import { encrypt } from "../encryption";
import { GET } from "@/app/api/cron/cloud-drive/route";
const pdf = Buffer.from("%PDF-test");
const f: FileRef = {
  id: "source",
  name: "Bail.pdf",
  size: pdf.length,
  side: "Drive",
  path: "Soc/Bail.pdf",
  sha: hash(pdf),
  dir: false,
  rev: "1",
};
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
function response(data: unknown, status = 200) {
  return Response.json(data, { status });
}
function remote(...res: Response[]) {
  const mock = vi.fn(async () => {
    const r = res.shift();
    if (!r) throw Error("appel inattendu");
    return r;
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}
describe("Mon Drive", () => {
  it("déduit les identiques et ne fusionne aucune variante", () => {
    expect(
      compare([f, { ...f, side: "GED", name: "Autre.pdf" }]).pairs,
    ).toEqual([]);
    expect(compare([f, f]).pairs).toHaveLength(1);
    const { pairs } = compare([
      f,
      { ...f, side: "GED", sha: "autre", name: "BAIL.PDF" },
    ]);
    expect(pairs.map((p) => p.conflict)).toEqual([true, true]);
    expect(compare([f], [f.sha]).pairs[0].conflict).toBe(true);
    expect(compare([f], [], [compare([f]).pairs[0].key]).pairs).toHaveLength(0);
  });
  it("écarte les relevés, les fichiers hors taille et les autres types", () => {
    expect(eligible(f)).toBe(true);
    for (const name of ["RIB.pdf", "SEPA.xml", "dossier/a.pdf", "appel.doc"])
      expect(eligible({ ...f, name })).toBe(false);
    expect(eligible({ ...f, size: 20 * 1024 * 1024 })).toBe(false);
  });
  it("lie les données de connexion à la société", () => {
    const value = encrypt(
      JSON.stringify({
        provider: "google",
        refresh: "test",
        userId: "u",
        societyId: "s",
        since: new Date(),
        run: "id",
      }),
    );
    expect(decode(keyFor("s"), value).userId).toBe("u");
    expect(() => decode(keyFor("t"), value)).toThrow();
  });
  it("exige le secret cron", async () => {
    expect((await GET(new Request("https://example.invalid"))).status).toBe(
      401,
    );
  });
  for (const p of Object.keys(providers) as Provider[]) {
    it("prépare la connexion et renouvelle " + p, async () => {
      vi.stubEnv("CLOUD_DRIVE_ORIGIN", "https://example.invalid");
      vi.stubEnv("CLOUD_" + p.toUpperCase() + "_ID", "test");
      vi.stubEnv("CLOUD_" + p.toUpperCase() + "_SECRET", "local-only");
      const url = new URL(authorization(p, "state", nonce()));
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      expect(url.searchParams.get("redirect_uri")).toBe(config(p)?.redirect);
      expect(url.href).not.toContain("local-only");
      remote(
        response({ access_token: "a", refresh_token: "r" }),
        response({ access_token: "b", refresh_token: "r2" }),
      );
      expect((await exchange(p, { code: "abc", verifier: "v" })).refresh).toBe(
        "r",
      );
      expect((await exchange(p, { refresh: "r" })).refresh).toBe("r2");
    });
  }
  it("Google Drive liste, lit, crée et vérifie l'empreinte", async () => {
    const api = remote(
      response({
        files: [{ id: "f", name: f.name, size: f.size, version: "2" }],
      }),
      new Response(pdf),
      response({ files: [] }),
      response({ id: "folder" }),
      response({ files: [] }),
      response({ id: "new", sha256Checksum: hash(pdf) }),
    );
    const page = await list("google", "a", "folder");
    expect(await download("google", "a", page.items[0])).toEqual(pdf);
    expect(await upload("google", "a", "folder", ["GED"], "x", pdf)).toBe(
      "new",
    );
    expect(api).toHaveBeenCalledTimes(6);
  });
  it("aucun écrasement en cas de conflit Google", async () => {
    const api = remote(
      response({ files: [{ id: "old", sha256Checksum: "different" }] }),
    );
    await expect(
      upload("google", "a", "folder", [], "x", pdf),
    ).rejects.toThrow();
    expect(api).toHaveBeenCalledTimes(1);
  });
  it("OneDrive copie puis relit sans envoyer le jeton à l'hôte de téléchargement", async () => {
    const data = {
      id: "ok",
      size: f.size,
      file: {},
      eTag: "1",
      "@microsoft.graph.downloadUrl": "https://demo.sharepoint.com/file",
    };
    const api = remote(
      response({ value: [data] }),
      response({}, 404),
      response(data),
      response(data),
      new Response(pdf, { headers: { "content-length": String(pdf.length) } }),
    );
    expect((await list("microsoft", "a", "")).items).toHaveLength(1);
    expect(await upload("microsoft", "a", "folder", [], "x", pdf)).toBe("ok");
    expect(api.mock.calls.at(-1)).toEqual([
      data["@microsoft.graph.downloadUrl"],
      expect.not.objectContaining({ headers: expect.anything() }),
    ]);
  });
  it("Dropbox accepte une reprise seulement si le contenu est identique", async () => {
    const content_hash = createHash("sha256")
      .update(Buffer.from(f.sha, "hex"))
      .digest("hex");
    remote(
      response({
        entries: [
          { path_display: "/Bail.pdf", name: f.name, size: f.size, rev: "1" },
        ],
      }),
      new Response(pdf),
      response({}, 409),
      response({ id: "ok", content_hash }),
    );
    const page = await list("dropbox", "a", "");
    expect(await download("dropbox", "a", page.items[0])).toEqual(pdf);
    expect(await upload("dropbox", "a", "/Mtég", [], "x", pdf)).toBe("ok");
  });
});

import { overlaps } from "./sync";
it("réserve la racine sans bloquer les dossiers frères", () => {
  expect(overlaps(["a", "b"], ["a", "b"])).toBe(true);
  expect(overlaps(["a"], ["a", "b"])).toBe(true);
  expect(overlaps(["a", "b"], ["a"])).toBe(true);
  expect(overlaps(["a", "b"], ["a", "c"])).toBe(false);
});

import { protectedPath } from "./sync";
it("écarte les dossiers bancaires et les pièces personnelles dans les sous-dossiers", () => {
  for (const path of [
    "Banques/mandat.pdf",
    "BANQUE/archives",
    "Société/Relevés bancaires/01.pdf",
    "Archives/Pièces d’identité/P.pdf",
    "Dossier/IBAN.pdf",
    "Banques_2026",
  ])
    expect(protectedPath(path)).toBe(true);
  expect(protectedPath("Immeuble/Produits/2026-11/Facture.pdf")).toBe(false);
});
it("un historique identique bloque la réimportation sans jamais être exporté", () => {
  const old: FileRef = {
    ...f,
    side: "GED",
    comparisonOnly: true,
    name: "Historique.pdf",
  };
  expect(compare([old]).pairs).toEqual([]);
  expect(compare([old, f]).pairs).toEqual([]);
  expect(compare([old, { ...f, sha: hash("different") }]).pairs).toHaveLength(
    1,
  );
  const current: FileRef = {
    ...old,
    comparisonOnly: false,
    sha: hash("new"),
    name: f.name,
  };
  expect(
    compare([old, f, current]).pairs.map((p) => [p.file.side, p.conflict]),
  ).toEqual([["GED", true]]);
});

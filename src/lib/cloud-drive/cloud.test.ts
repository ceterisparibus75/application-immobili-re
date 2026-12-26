// @vitest-environment node
vi.mock("@/lib/env", () => ({
  env: { ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") },
}));
import { describe, it, expect, vi, afterEach } from "vitest";
import { createHash } from "node:crypto";
import {
  namedAccess,
  googleAccess,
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
const acl = [
  { type: "user", role: "owner", id: "a" },
  { type: "user", role: "reader", id: "b" },
  { type: "user", role: "writer", id: "c" },
];
const access = namedAccess(acl);
const item = (id: string, parent?: string, pdf = false) =>
  response({
    id,
    parents: [parent],
    ownedByMe: true,
    trashed: false,
    permissions: acl,
    mimeType: pdf ? "application/pdf" : "application/vnd.google-apps.folder",
  });
it("refuse les accès publics, de groupe, incomplets et les substitutions de lecteur", async () => {
  expect(namedAccess([...acl].reverse())).toEqual(access);
  for (const entry of [
    { type: "anyone" },
    { type: "group" },
    { type: "domain" },
    { id: "" },
    { deleted: true },
    { expirationTime: "2030" },
  ])
    expect(() =>
      namedAccess([
        ...acl,
        { type: "user", role: "reader", id: "d", ...entry },
      ]),
    ).toThrow();
  expect(() => namedAccess(undefined)).toThrow();
  remote(item("root"), item("folder", "other"));
  await expect(
    googleAccess(
      "a",
      "root",
      namedAccess([acl[0], acl[2], { ...acl[1], id: "d" }]),
    ),
  ).rejects.toThrow();
  await expect(googleAccess("a", "folder", access, "root")).rejects.toThrow();
});
it("accepte une reprise sous les mêmes droits nominatifs sans nouvelle écriture", async () => {
  const api = remote(
    item("root"),
    response({
      files: [
        {
          id: "dir",
          shared: true,
          mimeType: "application/vnd.google-apps.folder",
        },
      ],
    }),
    item("dir", "root"),
    response({
      files: [{ id: "doc", shared: true, sha256Checksum: hash(pdf) }],
    }),
    item("doc", "dir", true),
  );
  expect(await upload("google", "a", "root", ["GED"], "x", pdf, access)).toBe(
    "doc",
  );
  expect(api).toHaveBeenCalledTimes(5);
});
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
      item("folder"),
      response({ files: [] }),
      response({ id: "child" }),
      item("child", "folder"),
      response({ files: [] }),
      response({ id: "new", sha256Checksum: hash(pdf) }),
      item("new", "child", true),
    );
    const page = await list("google", "a", "folder");
    expect(await download("google", "a", page.items[0])).toEqual(pdf);
    expect(
      await upload("google", "a", "folder", ["GED"], "x", pdf, access),
    ).toBe("new");
    expect(api).toHaveBeenCalledTimes(9);
  });
  it("aucun écrasement en cas de conflit Google", async () => {
    const api = remote(
      item("folder"),
      response({ files: [{ id: "old", sha256Checksum: "different" }] }),
    );
    await expect(
      upload("google", "a", "folder", [], "x", pdf, access),
    ).rejects.toThrow();
    expect(api).toHaveBeenCalledTimes(2);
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
    expect(await upload("microsoft", "a", "folder", [], "x", pdf, access)).toBe(
      "ok",
    );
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

import { canExport, parseCategories } from "./sync";
it("limite les exports aux catégories explicitement choisies", () => {
  expect(canExport(undefined, "facture")).toBe(false);
  const all = parseCategories(["bail", "facture", "avenant", "quittance"]);
  for (const k of all) expect(canExport(all, k)).toBe(true);
  expect(canExport(["bail"], "facture")).toBe(false);
  for (const k of ["autre", "rib", "constructor", ""]) {
    expect(canExport(all, k)).toBe(false);
    expect(() => parseCategories([k])).toThrow();
  }
});

import { automatic, markHistory, type Connection } from "./sync";
import { POST } from "@/app/api/cron/cloud-drive/route";
it("réserve les imports automatiques au dossier Google identifié", () => {
  const c = {
    provider: "google",
    root: { name: "Soc" },
    scan: { inbox: "in" },
  } as Connection;
  const file = {
    ...f,
    parentId: "in",
    path: "Soc/MyGestia - Imports/Bail.pdf",
  };
  const p = { key: "p", file, conflict: false };
  expect(automatic(c, p)).toBe(true);
  expect(automatic(c, { ...p, conflict: true })).toBe(false);
  expect(automatic(c, { ...p, historical: true })).toBe(false);
  expect(automatic({ ...c, provider: "dropbox" }, p)).toBe(false);
  for (const x of [
    { parentId: "other" },
    { path: "Soc/Archives/Bail.pdf" },
    { path: "Soc/MyGestia - Imports/Sous/Bail.pdf" },
  ])
    expect(automatic(c, { ...p, file: { ...file, ...x } })).toBe(false);
});
it("n’identifie un historique qu’avec une empreinte envoyée unique retrouvée des deux côtés", () => {
  const x = { ...f, name: "ABC-2026-0020.pdf" },
    other = { ...x, id: "other", sha: hash("other") };
  const items = [x, other, { ...x, side: "GED" as const }];
  const { pairs } = compare(items);
  for (const proofs of [
    [null],
    [x.sha, other.sha],
    [other.sha],
    [hash("missing")],
    [x.sha],
  ]) {
    markHistory(items, pairs, new Map([["abc-2026-0020", new Set(proofs)]]));
    expect(!!pairs[0].historical).toBe(
      proofs.length === 1 && proofs[0] === x.sha,
    );
  }
});
it("refuse un contrôle ciblé non authentifié", async () => {
  expect((await POST(new Request("https://example.invalid"))).status).toBe(401);
});

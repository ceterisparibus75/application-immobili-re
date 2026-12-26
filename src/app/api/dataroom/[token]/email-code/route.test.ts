import { agreementText, receiptText } from "@/lib/dataroom-nda";
import { validReceipt, signedScope } from "@/lib/dataroom-nda-server";
import { verifyViewerToken } from "@/lib/dataroom-viewer";
import { checkDataroomSignature } from "@/lib/dataroom-entitlements";
vi.mock("@/lib/dataroom-entitlements", () => ({ checkDataroomSignature: vi.fn(async () => ({ allowed: true })) }));
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  ipLimit: vi.fn(),
  codeLimit: vi.fn(),
  verifyLimit: vi.fn(),
  roomLimit: vi.fn(),
  quota: vi.fn(),
  send: vi.fn(),
  compare: vi.fn(),
}));
vi.mock("@/lib/rate-limit", () => ({
  getApiRatelimit: () => ({ limit: mocks.ipLimit }),
  getDataroomViewerCodeRatelimit: () => ({ limit: mocks.codeLimit }),
  getDataroomViewerVerifyRatelimit: () => ({ limit: mocks.verifyLimit }),
  getDataroomViewerRoomRatelimit: () => ({ limit: mocks.roomLimit }),
}));
vi.mock("@/lib/email-quota", () => ({ consumeEmailQuota: mocks.quota }));
vi.mock("@/lib/email", () => ({ sendDataroomViewerCodeEmail: mocks.send }));
vi.mock("bcryptjs", () => ({ default: { compare: mocks.compare } }));

import { NextRequest } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";
import { hashDataroomShareToken } from "@/lib/dataroom-share-token";
import { GET as accessRoom } from "../route";
import { POST as requestCode } from "./route";
import { POST as verifyEmail } from "../verify-email/route";

const TOKEN = "C".repeat(43);
const room = {
  id: "dr1",
  societyId: "s1",
  name: "Cession",
  status: "ACTIF",
  expiresAt: new Date("2099-01-01"),
  password: "hash",
  accessMode: "EMAIL_REQUIRED",
  shareToken: hashDataroomShareToken(TOKEN),
  society: { name: "SCI A" },
};

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`https://app.test/api/dataroom/${TOKEN}/${path}`, {
    method: "POST",
    headers: { "x-dataroom-password": "correct", "x-forwarded-for": "10.0.0.1", ...headers },
    body: JSON.stringify(body),
  });
}
const params = { params: Promise.resolve({ token: TOKEN }) };

describe("vérification d'adresse d'une dataroom (revue du 20/12/2026, constat 6)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const l of [mocks.ipLimit, mocks.codeLimit, mocks.verifyLimit, mocks.roomLimit])
      l.mockResolvedValue({ success: true });
    mocks.compare.mockResolvedValue(true);
    mocks.quota.mockResolvedValue(null);
    mocks.send.mockResolvedValue({ success: true });
    prismaMock.dataroom.findUnique.mockResolvedValue(room as never);
  });

  describe("Signature électronique des accords", () => {
    const signedRoom = { ...room, ndaRequired: true, accessMode: "LINK" };
    const identity = {
      signer: "Chloé D’Orléans",
      email: "chloe@example.fr",
      consent: true,
      agreement: agreementText("SCI A", "Cession"),
    };
    beforeEach(() => {
      prismaMock.dataroom.findUnique.mockResolvedValue(signedRoom as never);
      prismaMock.dataroom.findFirst.mockResolvedValue(signedRoom as never);
    });
    it("présente uniquement le texte après validation du mot de passe, sans envoi", async () => {
      const preview = { email: identity.email, previewAgreement: true };
      mocks.compare.mockResolvedValueOnce(false);
      expect((await requestCode(post("email-code", preview), params)).status).toBe(401);
      const res = await requestCode(post("email-code", preview), params);
      expect(res.headers.get("cache-control")).toContain("no-store");
      expect(await res.json()).toEqual({ agreement: identity.agreement });
      expect(mocks.send).not.toHaveBeenCalled();
      expect(mocks.quota).not.toHaveBeenCalled();
      expect(mocks.codeLimit).not.toHaveBeenCalled();
    });
    async function prepare() {
      const res = await requestCode(post("email-code", identity), params);
      expect(res.status).toBe(200);
      const { challenge } = await res.json();
      const sent = mocks.send.mock.calls[0][0];
      expect(sent.signer).toBe(identity.signer);
      return { ...identity, challenge, code: sent.code };
    }
    it("bloque une signature sans consentement, sans nom complet ou hors formule", async () => {
      for (const input of [{ consent: false }, { signer: "Jean" }, { agreement: "ancien texte" }]) {
        expect((await requestCode(post("email-code", { ...identity, ...input }), params)).status).toBe(400);
      }
      vi.mocked(checkDataroomSignature).mockResolvedValueOnce({ allowed: false });
      expect((await requestCode(post("email-code", identity), params)).status).toBe(403);
      expect(mocks.send).not.toHaveBeenCalled();
    });
    it("lie le code à la version et au signataire, puis la session à la preuve", async () => {
      const input = await prepare();
      for (const changed of [
        { signer: "Jean Martin" },
        { email: "jean@example.fr" },
        { consent: false },
        { agreement: "V2" },
      ])
        expect((await verifyEmail(post("verify-email", { ...input, ...changed }), params)).status).toBe(400);
      expect(prismaMock.dataroomSignature.create).not.toHaveBeenCalled();
      const response = await verifyEmail(post("verify-email", input), params);
      expect(response.status).toBe(200);
      const { receipt, viewerToken } = await response.json();
      expect(receiptText(receipt)).toContain(identity.signer);
      expect(validReceipt(receipt, identity.agreement)).toBe(true);
      expect(validReceipt({ ...receipt, signer: "Autre Nom" }, identity.agreement)).toBe(false);
      expect(
        verifyViewerToken(
          { dataroomId: room.id, shareTokenHash: signedScope(room.shareToken, receipt.id) },
          viewerToken,
        ),
      ).toBe(identity.email);
      expect(verifyViewerToken({ dataroomId: room.id, shareTokenHash: room.shareToken }, viewerToken)).toBeNull();
      expect(receipt.challengeHash).toBeUndefined();
    });
    it("ouvre la salle avec le justificatif signé et contrôle son texte à chaque accès", async () => {
      const signed = await verifyEmail(post("verify-email", await prepare()), params);
      const { receipt, viewerToken } = await signed.json();
      prismaMock.dataroom.findUnique.mockResolvedValue({ ...signedRoom, documents: [], creator: null } as never);
      prismaMock.dataroomSignature.findFirst.mockResolvedValue({
        ...receipt,
        signedAt: new Date(receipt.signedAt),
      } as never);
      const read = () =>
        accessRoom(
          new NextRequest("https://app.test/api/dataroom/" + TOKEN, {
            headers: { "x-dataroom-password": "correct", "x-viewer-token": viewerToken, "x-nda-receipt": receipt.id },
          }),
          params,
        );
      expect((await read()).status).toBe(200);
      expect(prismaMock.dataroomAccess.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ viewerName: identity.signer, viewerEmail: identity.email }),
      });
      prismaMock.dataroom.findUnique.mockResolvedValue({
        ...signedRoom,
        name: "Autre dossier",
        documents: [],
        creator: null,
      } as never);
      expect((await read()).status).toBe(403);
      expect(prismaMock.dataroomAccess.create).toHaveBeenCalledTimes(1);
    });
    it("ne délivre aucune session si la signature est déjà consommée ou si l’enregistrement échoue", async () => {
      const input = await prepare();
      for (const [err, status] of [
        [{ code: "P2002" }, 409],
        [new Error("DB"), 503],
      ] as const) {
        prismaMock.dataroomSignature.create.mockRejectedValueOnce(err);
        const res = await verifyEmail(post("verify-email", input), params);
        expect(res.status).toBe(status);
        expect((await res.json()).viewerToken).toBeUndefined();
      }
    });
    it("revérifie les conditions au moment de la signature", async () => {
      const input = await prepare();
      prismaMock.dataroom.findFirst.mockResolvedValueOnce(null);
      expect((await verifyEmail(post("verify-email", input), params)).status).toBe(409);
      expect(prismaMock.dataroomSignature.create).not.toHaveBeenCalled();
    });
  });

  it("envoie le code à l'adresse puis délivre un jeton de visiteur avec le bon code", async () => {
    const res = await requestCode(post("email-code", { email: "Jean@Exemple.fr" }), params);
    expect(res.status).toBe(200);
    const { challenge } = await res.json();
    const sent = mocks.send.mock.calls[0][0] as { to: string; code: string; societyId: string };
    expect(sent.to).toBe("jean@exemple.fr");
    expect(sent.societyId).toBe("s1");
    expect(mocks.codeLimit).toHaveBeenCalledWith(expect.stringMatching(/^dr1:[a-f0-9]{64}$/));

    const bad = await verifyEmail(
      post("verify-email", { email: "jean@exemple.fr", code: sent.code === "000000" ? "111111" : "000000", challenge }),
      params,
    );
    expect(bad.status).toBe(400);

    const ok = await verifyEmail(
      post("verify-email", { email: "jean@exemple.fr", code: sent.code, challenge }),
      params,
    );
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.email).toBe("jean@exemple.fr");
    expect(typeof body.viewerToken).toBe("string");
  });

  it("refuse une dataroom qui n'est pas en mode « E-mail requis »", async () => {
    prismaMock.dataroom.findUnique.mockResolvedValue({ ...room, accessMode: "LINK" } as never);
    const res = await requestCode(post("email-code", { email: "a@b.fr" }), params);
    expect(res.status).toBe(400);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("exige le mot de passe d'une dataroom protégée avant tout envoi", async () => {
    prismaMock.dataroom.findUnique.mockResolvedValue({ ...room, password: "$2a$hash" } as never);
    mocks.compare.mockResolvedValue(false);
    const res = await requestCode(post("email-code", { email: "a@b.fr" }, { "x-dataroom-password": "faux" }), params);
    expect(res.status).toBe(401);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("limite les envois par adresse et respecte le quota de courriels de la société", async () => {
    mocks.codeLimit.mockResolvedValue({ success: false });
    expect((await requestCode(post("email-code", { email: "a@b.fr" }), params)).status).toBe(429);
    mocks.codeLimit.mockResolvedValue({ success: true });
    mocks.quota.mockResolvedValue("plafond atteint");
    expect((await requestCode(post("email-code", { email: "a@b.fr" }), params)).status).toBe(429);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("plafonne les codes par dataroom, toutes adresses confondues (quota de courriels protégé)", async () => {
    mocks.roomLimit.mockResolvedValue({ success: false });
    const res = await requestCode(post("email-code", { email: "nouvelle@b.fr" }), params);
    expect(res.status).toBe(429);
    expect(mocks.roomLimit).toHaveBeenCalledWith("dr1");
    expect(mocks.quota).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("limite les essais de code par adresse", async () => {
    mocks.verifyLimit.mockResolvedValue({ success: false });
    const res = await verifyEmail(post("verify-email", { email: "a@b.fr", code: "123456", challenge: "1.x" }), params);
    expect(res.status).toBe(429);
  });

  it("jeton de partage inconnu ou ancien : 404 sans requête", async () => {
    const res = await requestCode(post("email-code", { email: "a@b.fr" }), {
      params: Promise.resolve({ token: "cmn0i838h0001u1twh40z9zsg" }),
    });
    expect(res.status).toBe(404);
    expect(prismaMock.dataroom.findUnique).not.toHaveBeenCalled();
  });
});

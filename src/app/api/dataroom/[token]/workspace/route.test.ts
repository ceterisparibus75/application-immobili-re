import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { defaults } from "@/lib/dataroom-workspace";
const f = vi.hoisted(() => ({
  transaction: vi.fn(),
  viewer: vi.fn(),
  tier: vi.fn(),
  personal: vi.fn(),
  quota: vi.fn(),
  enabled: vi.fn(),
  ai: vi.fn(),
  read: vi.fn(),
  download: vi.fn(),
}));
vi.mock("@/lib/dataroom-share-access", () => ({ getDataroomViewer: f.viewer }));
vi.mock("@/lib/dataroom-entitlements", () => ({ dataroomTier: f.tier }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: f.transaction,
    dataroomPersonal: { findMany: f.personal },
  },
}));
vi.mock("@/lib/ai-quota", () => ({ consumeAiQuota: f.quota }));
vi.mock("@/lib/document-ai", () => ({ reviewRoomInventory: f.ai }));
vi.mock("@/lib/society-storage", () => ({
  downloadSocietyStorageFile: f.download,
}));
vi.mock("@/lib/document-fulltext", () => ({ readPdfPages: f.read }));
vi.mock("@/lib/society-ai", () => ({ isSocietyAiEnabled: f.enabled }));
import { POST } from "./route";
const payload = { kind: "query", ids: ["p"], question: "Quels loyers ?" };
const call = (input: unknown, token = "i-token") =>
  POST(
    new Request("http://localhost", {
      method: "POST",
      body: JSON.stringify(input),
    }),
    { params: Promise.resolve({ token }) },
  );
function access(watermarkEnabled = false, tracking = false) {
  const doc = {
    id: "p",
    societyId: "s",
    mimeType: "application/pdf",
    fileSize: 2,
    storagePath: "path",
    fileName: "bail.pdf",
    versions: [],
  };
  return {
    dataroom: {
      id: "room",
      societyId: "s",
      password: "hash",
      updatedAt: new Date(0),
      shareToken: "share",
      watermarkEnabled,
      allowDownload: true,
      workspace: {
        presentation: { ...defaults, tracking, enabledAI: true },
        comments: [],
        revision: 1,
      },
      documents: [
        { document: doc, accessLevel: "VISIBLE" },
        { document: { ...doc, id: "secret" }, accessLevel: "HIDDEN" },
      ],
    },
    invite: { id: "a", email: "a@example.com" },
    group: { id: "g", permission: "VIEW_DOWNLOAD" },
    viewerEmailVerified: true,
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  f.viewer.mockResolvedValue(access());
  f.enabled.mockResolvedValue(true);
  f.tier.mockResolvedValue("ENTERPRISE");
  f.personal.mockResolvedValue([]);
  f.download.mockResolvedValue({ buffer: Buffer.from("ab") });
  f.read.mockResolvedValue(["", "Bail à échéance"]);
  f.ai.mockResolvedValue(JSON.stringify([{fichier:1,page:2,citation:"Bail à échéance",constat:"Résultat"}]));
});
describe("Accès personnel et IA de l’invité", () => {
  it("réserve les notes aux invitations identifiées", async () => {
    expect((await call({ kind: "load" }, "general")).status).toBe(403);
    f.viewer.mockResolvedValue({ ...access(), viewerEmailVerified: false });
    expect((await call({ kind: "load" })).status).toBe(403);
    expect(f.personal).not.toHaveBeenCalled();
  });
  it("cloisonne la requête sur les pièces visibles, l’invitation et le dossier", async () => {
    const response = await call({ kind: "load" });
    expect(response.status).toBe(200);
    expect(f.personal.mock.calls[0][0].where).toEqual({
      invitationId: "a",
      dataroomId: "room",
      documentId: { in: ["p"] },
    });
    expect((await response.json()).searchable).toEqual(["p"]);
  });
  it("refuse une pièce masquée ou un plan insuffisant sans consommer d’IA", async () => {
    expect((await call({ ...payload, ids: ["secret"] })).status).toBe(403);
    f.tier.mockResolvedValue("BUSINESS");
    expect((await call(payload)).status).toBe(403);
    expect(f.quota).not.toHaveBeenCalled();
  });
  it("exclut les PDF filigranés de la recherche et de la transmission à l’IA", async () => {
    f.viewer.mockResolvedValue(access(true));
    expect((await (await call({ kind: "load" })).json()).searchable).toEqual(
      [],
    );
    expect((await call(payload)).status).toBe(403);
    expect(f.quota).not.toHaveBeenCalled();
    expect(f.download).not.toHaveBeenCalled();
  });
  it("écarte la réponse si le filigrane devient obligatoire ou le forfait change", async () => {
    f.viewer
      .mockResolvedValueOnce(access())
      .mockResolvedValueOnce(access(true));
    expect((await call(payload)).status).toBe(403);
    f.tier
      .mockResolvedValueOnce("ENTERPRISE")
      .mockResolvedValueOnce("BUSINESS");
    expect((await call(payload)).status).toBe(403);
    expect(f.ai).not.toHaveBeenCalled();
  });
  it.each(["pulse", "save"])(
    "revalide la salle et le groupe sous verrou avant %s",
    async (kind) => {
      f.viewer.mockResolvedValue(access(false, true));
      const check = vi.fn().mockResolvedValue(null);
      const lock = vi.fn(),
        findFirst = vi.fn();
      f.transaction.mockImplementation((fn) =>
        fn({
          $queryRaw: lock,
          dataroomInvitation: { findFirst: check },
          dataroomPersonal: { findFirst },
        }),
      );
      expect(
        (
          await call({
            kind,
            documentId: "p",
            favorite: true,
            note: "",
            reviewed: false,
            revision: null,
          })
        ).status,
      ).toBe(409);
      expect(lock).toHaveBeenCalledTimes(2);
      expect(check.mock.calls[0][0].where).toMatchObject({
        id: "a",
        dataroomId: "room",
        email: "a@example.com",
        groupId: "g",
        revokedAt: null,
        room: {
          societyId: "s",
          status: "ACTIF",
          password: "hash",
          shareToken: "share",
          updatedAt: new Date(0),
        },
      });
      expect(findFirst).not.toHaveBeenCalled();
    },
  );
  it("écarte toute réponse après révocation", async () => {
    f.viewer
      .mockResolvedValueOnce(access())
      .mockResolvedValueOnce(access())
      .mockResolvedValueOnce(NextResponse.json({}, { status: 403 }));
    expect((await call(payload)).status).toBe(403);
    expect(f.ai).toHaveBeenCalledOnce();
  });
  it("ne transmet que le texte autorisé et attribue ses sources", async () => {
    const response = await call(payload);
    expect(await response.json()).toEqual({
      citations: [{id:"p",page:2,quote:"Bail à échéance",answer:"Résultat"}],
    });
    expect(f.ai.mock.calls[0][0]).not.toContain("secret");
  });
  it("écarte une citation qui existe seulement sur une autre page", async () => {
    f.ai.mockResolvedValue(JSON.stringify([{fichier:1,page:1,citation:"Bail à échéance",constat:"Résultat"}]));
    expect((await call(payload)).status).toBe(422);
  });
  it("respecte la désactivation du suivi et le quota de la société", async () => {
    expect((await call({ kind: "pulse", documentId: "p" })).status).toBe(403);
    f.quota.mockResolvedValue("épuisé");
    expect((await call(payload)).status).toBe(429);
    expect(f.download).not.toHaveBeenCalled();
  });
});

it("n’expose aucune sélection IA si la société la désactive", async () => {
  f.enabled.mockResolvedValue(false);
  expect((await (await call({ kind: "load" })).json()).searchable).toEqual([]);
  expect((await call(payload)).status).toBe(403);
  expect(f.quota).not.toHaveBeenCalled();
  expect(f.download).not.toHaveBeenCalled();
});
it("revérifie l’activation après la lecture PDF", async () => {
  f.enabled.mockResolvedValueOnce(true).mockResolvedValue(false);
  expect((await call(payload)).status).toBe(403);
  expect(f.ai).not.toHaveBeenCalled();
});

describe("Recherche et contexte de l’assistant de dataroom", () => {
  async function scope() {
    return (await (await call({kind:"load"})).json()).assistantScope;
  }
  it("classe une pièce éligible sans transmettre le texte ou consommer une analyse",async()=>{
    const rank = {...payload,kind:"rank",scope:await scope(),question:"Quelle échéance ?"};
    const response=await call(rank);
    expect(response.status).toBe(200);
    const data=await response.json();
    expect(data.hits).toHaveLength(1);
    expect(data.hits[0].score).toBeGreaterThan(0);
    expect(JSON.stringify(data)).not.toContain("Bail à échéance");
    expect((await call({...rank,ids:["secret"]})).status).toBe(403);
    expect(f.download).toHaveBeenCalledOnce();
    expect(f.quota).not.toHaveBeenCalled();
    expect(f.ai).not.toHaveBeenCalled();
  });
  it("invalide l’historique si une pièce a changé avant la question suivante",async()=>{
    const signature=await scope();
    const updated=access();
    updated.dataroom.documents[0].document.storagePath="nouveau";
    f.viewer.mockResolvedValue(updated);
    expect((await call({...payload,scope:signature,previous:["Quel loyer ?"]})).status).toBe(403);
    expect(f.quota).not.toHaveBeenCalled();
    expect(f.download).not.toHaveBeenCalled();
    expect(f.ai).not.toHaveBeenCalled();
  });
  it("écarte toute réponse si le groupe perd le téléchargement après l’analyse",async()=>{
    const revoked=access();
    revoked.group.permission="VIEW";
    f.viewer.mockResolvedValueOnce(access()).mockResolvedValueOnce(access()).mockResolvedValueOnce(revoked);
    expect((await call(payload)).status).toBe(403);
    expect(f.ai).toHaveBeenCalledOnce();
  });
  it("ne transmet pas les noms internes, les notes ou un IBAN des questions précédentes",async()=>{
    const iban="FR7630006000011234567890189";
    const continuation={...payload,scope:await scope(),previous:["Quel est le loyer ?","IBAN "+iban]};
    expect((await call({...continuation,note:"secret"})).status).toBe(400);
    expect((await call({...continuation,previous:Array(4).fill("un loyer")})).status).toBe(400);
    const result=await call({...continuation,references:[
      {id:"p",page:2,quote:"Bail à échéance"},
      {id:"p",page:1,quote:"Bail à échéance"},
      {id:"p",page:2,quote:"Texte non vérifié"},
      {id:"secret",page:2,quote:"Bail à échéance"},
    ]});
    expect((await result.json()).analysed).toEqual(["p"]);
    expect(f.ai).toHaveBeenCalledOnce();
    expect(f.quota).toHaveBeenCalledOnce();
    const sent=JSON.stringify(f.ai.mock.calls[0]);
    expect(sent).toContain("Quel est le loyer");
    expect(sent).not.toContain("bail.pdf");
    expect(sent).not.toContain(iban);
    expect(sent).not.toContain(continuation.scope);
    expect(sent).not.toContain("Texte non vérifié");
    expect(f.ai.mock.calls[0][1]).toContain('"extraitsPrecedents":[{"fichier":1,"page":2,"citation":"Bail à échéance"}]');
  });
  it("écarte les scans sans texte et ne classe pas une pièce après modification des droits",async()=>{
    const rank = {...payload,kind:"rank",scope:await scope()};
    f.read.mockResolvedValueOnce([""," "]);
    expect(await (await call(rank)).json()).toEqual({hits:[{id:"p",score:0,readable:false}]});
    f.viewer.mockResolvedValueOnce(access()).mockResolvedValueOnce(access(true));
    expect((await call(rank)).status).toBe(403);
    expect(f.ai).not.toHaveBeenCalled();
  });
});

it("l’agent Indexations repère les clauses sans transférer les extraits avant analyse et respecte le périmètre",async()=>{
 const scope=(await (await call({kind:"load"})).json()).assistantScope;
 const req={...payload,scope,specialist:"indexation"};
 f.read.mockResolvedValue(["Avenant de révision annuelle · I.L.A.T. du 3e trimestre avec plafond, bail 8888","Bail à échéance"]);
 expect((await call({...req,kind:"rank",scope:undefined})).status).toBe(403);
 expect((await call({...req,kind:"rank",ids:["secret"]})).status).toBe(403);
 const result=await (await call({...req,kind:"rank"})).json();
 expect(result.hits[0].markers).toEqual([{page:1,indices:["ILAT"],signals:["clause","période","limite","avenant"]}]);
 expect(JSON.stringify(result)).not.toContain("8888");
 expect(f.ai).not.toHaveBeenCalled();
 expect(f.quota).not.toHaveBeenCalled();
 expect((await call(req)).status).toBe(200);
 expect(f.ai.mock.calls[0][1]).toContain("agent documentaire Indexations");
 expect(f.quota).toHaveBeenCalledOnce();
});

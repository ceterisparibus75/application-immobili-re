// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { receiveContribution } from "./dataroom-contribution";
const { upload, remove } = vi.hoisted(() => ({ upload: vi.fn(), remove: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ storage: { from: () => ({ upload, remove }) } }) }));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_SUPABASE_URL: "https://test.example", SUPABASE_SERVICE_ROLE_KEY: "test" },
}));
function request(content = "%PDF-test") {
  const body = new FormData();
  body.set("file", new File([content], "acte.pdf", { type: "application/pdf" }));
  return new Request("https://test.example", { method: "POST", headers: { "content-length": "1234" }, body });
}
beforeEach(() => {
  vi.clearAllMocks();
  upload.mockResolvedValue({ error: null });
  prismaMock.dataroomEvent.count.mockResolvedValue(0);
  prismaMock.dataroomInvitation.findFirst.mockResolvedValue({
    groupId: "depot",
    room: { templateKey: "VENTE_IMMOBILIERE" },
  } as never);
  prismaMock.dataroomDocument.aggregate.mockResolvedValue({ _max: { sortOrder: 11 } } as never);
  prismaMock.document.create.mockResolvedValue({ id: "doc" } as never);
});
it("dépose une pièce masquée, en dernière position, avec un événement", async () => {
  const response = await receiveContribution(request(), "i", "r", "s");
  expect(response.status).toBe(200);
  expect(prismaMock.dataroomDocument.create).toHaveBeenCalledWith({
    data: expect.objectContaining({ dataroomId: "r", accessLevel: "HIDDEN", sortOrder: 12 }),
  });
  expect(prismaMock.dataroomEvent.create).toHaveBeenCalledWith({
    data: { invitationId: "i", documentId: "doc", kind: "upload" },
  });
});
it("refuse un format incohérent avant tout dépôt", async () => {
  expect((await receiveContribution(request("exemple"), "i", "r", "s")).status).toBe(400);
  expect(upload).not.toHaveBeenCalled();
});
it("nettoie le fichier si la dernière place est prise pendant le dépôt", async () => {
  prismaMock.dataroomEvent.count.mockResolvedValueOnce(19).mockResolvedValueOnce(20);
  expect((await receiveContribution(request(), "i", "r", "s")).status).toBe(403);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(prismaMock.document.create).not.toHaveBeenCalled();
});

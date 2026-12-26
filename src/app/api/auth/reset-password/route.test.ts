import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  getLoginRatelimit: () => ({ limit: vi.fn().mockResolvedValue({ success: true }) }),
}));
vi.mock("bcryptjs", () => ({ hashSync: vi.fn().mockReturnValue("bcrypt-hash") }));

import { NextRequest } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";
import { hashResetToken, RESET_LINK_SCOPE, signupCodeScope } from "@/lib/reset-token";
import { POST } from "./route";

const PASSWORD = "Motdepasse-tres-solide-2026!";
const LINK = "c".repeat(64);
const hashLink = (t: string) => hashResetToken(t, RESET_LINK_SCOPE);

function request(token: string) {
  return new NextRequest("https://app.test/api/auth/reset-password", {
    method: "POST",
    body: JSON.stringify({ token, password: PASSWORD }),
  });
}

describe("POST /api/auth/reset-password — jeton stocké en empreinte", () => {
  beforeEach(() => {
    prismaMock.user.updateMany.mockResolvedValue({ count: 1 });
  });

  it("accepte le jeton reçu par courriel et le consomme sous condition", async () => {
    const stored = hashLink(LINK);
    prismaMock.user.findFirst.mockResolvedValue({
      id: "u1", isActive: true,
      resetToken: stored,
      resetTokenExpiresAt: new Date(Date.now() + 60_000),
    } as never);

    const res = await POST(request(LINK));
    expect(res.status).toBe(200);
    expect(prismaMock.user.findFirst).toHaveBeenCalledWith({
      where: { isActive: true, resetToken: { in: [stored] } },
    });
    expect(prismaMock.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: "u1", isActive: true, resetToken: stored, OR: expect.any(Array) }), data: expect.objectContaining({ sessionVersion: { increment: 1 } }) }),
    );
  });

  it("refuse l'empreinte lue dans la table, sans même interroger la base", async () => {
    const res = await POST(request(hashLink(LINK)));
    expect(res.status).toBe(400);
    expect(prismaMock.user.findFirst).not.toHaveBeenCalled();
  });

  it("refuse un second usage simultané du même lien", async () => {
    prismaMock.user.findFirst.mockResolvedValue({
      id: "u1", isActive: true,
      resetToken: hashLink(LINK),
      resetTokenExpiresAt: new Date(Date.now() + 60_000),
    } as never);
    prismaMock.user.updateMany.mockResolvedValue({ count: 0 });
    const res = await POST(request(LINK));
    expect(res.status).toBe(400);
  });

  it.each([{ isActive: false }, { isActive: true, lockedUntil: new Date(Date.now() + 60_000) }])("préserve les restrictions de compte %o", async flags => {
    prismaMock.user.findFirst.mockResolvedValue({ ...flags, id: "u1", resetToken: hashLink(LINK),
      resetTokenExpiresAt: new Date(Date.now() + 60_000) } as never);
    expect((await POST(request(LINK))).status).toBe(400);
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
  });

  it("refuse un lien expiré", async () => {
    prismaMock.user.findFirst.mockResolvedValue({
      id: "u1", isActive: true,
      resetToken: hashLink(LINK),
      resetTokenExpiresAt: new Date(Date.now() - 1),
    } as never);
    const res = await POST(request(LINK));
    expect(res.status).toBe(400);
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
  });

  it("refuse un code d'inscription à 6 chiffres, sans interroger la base (relecture du 20/12/2026)", async () => {
    const res = await POST(request("123456"));
    expect(res.status).toBe(400);
    expect(prismaMock.user.findFirst).not.toHaveBeenCalled();
    expect(hashResetToken("123456", signupCodeScope("a@b.fr"))).not.toBe(hashLink("123456"));
  });
});

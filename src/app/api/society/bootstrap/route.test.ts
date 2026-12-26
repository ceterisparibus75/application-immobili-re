// @vitest-environment node
import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";
import { GET } from "./route";

vi.mock("@/lib/auth-session", () => ({ getFullSession: async () => ({ user: { id: "u" } }) }));

it.each([["/baux", "/baux"], ["/\\example.org", "/dashboard"]])("garde la destination %s sur l’origine", async (path, expected) => {
  prismaMock.userSociety.findFirst.mockResolvedValue({ societyId: "s" } as never);
  const response = await GET(new NextRequest("https://app.test/api/society/bootstrap?redirect=" + encodeURIComponent(path)));
  expect(response.headers.get("location")).toBe("https://app.test" + expected);
});

// @vitest-environment node
import { it, expect, vi } from "vitest";
import { watchDrives } from "./watch";
import { groupVersions, incident } from "./progress";
const m = vi.hoisted(() => ({
  store: new Map<string, string>(),
  send: vi.fn(),
}));
vi.mock("@/lib/email", () => ({ sendSecurityAlertEmail: m.send }));
vi.mock("./sync", () => ({
  decode: (_: string, s: string) => JSON.parse(s),
  keyFor: (id: string) => "drive:" + id,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    appSetting: {
      findMany: async ({
        where,
      }: {
        where: { key: { startsWith?: string } };
      }) => (where.key.startsWith ? [{ key: "drive:s" }] : []),
      findUnique: async ({ where }: { where: { key: string } }) => ({
        value: m.store.get(where.key),
      }),
      upsert: async ({ create }: { create: { key: string; value: string } }) =>
        m.store.set(create.key, create.value),
    },
  },
}));
it("attend deux rotations, respecte une pause et signale immédiatement une interruption", () => {
  const last = new Date(0).toISOString();
  expect(incident({ activated: last }, true, 4, 7199999)).toBeUndefined();
  expect(incident({ activated: last }, true, 4, 7200000)).toBe(last);
  expect(incident({ succeeded: last }, false, 4, 8200000)).toBeUndefined();
  expect(incident({ interrupted: last }, false, 4, 1)).toBe(last);
});
it("réessaie une alerte en échec, évite les rappels puis réarme après reprise", async () => {
  const state = {
    active: true,
    run: "instance",
    progress: { succeeded: new Date(0).toISOString() },
    refresh: "private",
  };
  m.store.set("drive:s", JSON.stringify(state));
  const now = new Date(7200000);
  m.send
    .mockResolvedValueOnce({ success: false })
    .mockResolvedValue({ success: true });
  expect(await watchDrives(now)).toBe(false);
  expect(await watchDrives(now)).toBe(true);
  await watchDrives(now);
  expect(m.send).toHaveBeenCalledTimes(2);
  expect(m.send.mock.calls[0][0].idempotencyKey).toBe(
    m.send.mock.calls[1][0].idempotencyKey,
  );
  expect(JSON.stringify(m.send.mock.calls)).not.toContain("private");
  state.progress.succeeded = now.toISOString();
  m.store.set("drive:s", JSON.stringify(state));
  await watchDrives(now);
  await watchDrives(new Date(14400000));
  expect(m.send).toHaveBeenCalledTimes(3);
});
it("regroupe les versions au-delà de la pagination sans perdre les choix individuels", () => {
  const names = [
    "ABC-2026-0010_original.pdf",
    ...Array.from({ length: 28 }, (_, i) => i + ".pdf"),
    "ABC-2026-0010.pdf",
    "Factures de pose.pdf",
    "FACTURES DE POSE.PDF",
  ];
  const groups = groupVersions(names.map((name) => ({ file: { name } })));
  expect(groups).toHaveLength(names.length);
  expect(groups[1]).toMatchObject({
    index: 2,
    total: 2,
    row: { file: { name: "ABC-2026-0010.pdf" } },
  });
  expect(groups.at(-1)?.total).toBe(2);
});

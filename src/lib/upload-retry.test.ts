import { afterEach, expect, it, vi } from "vitest";
import { uploadStep, registerLeasePdf } from "./upload-retry";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it.each(["tus-create", "tus-patch", "register"])("attend le quota sans changer le corps de %s", async step => {
  vi.useFakeTimers();
  const send = vi.fn().mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "3" } }))
    .mockResolvedValue(new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", send);
  const init = { method: "POST", body: new Blob(["abc"]), headers: { "x-upload-offset": "123" } };
  const result = uploadStep(step, init);
  await vi.advanceTimersByTimeAsync(3000);
  expect(send).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(100);
  expect((await result).ok).toBe(true);
  expect(send.mock.calls[1]).toEqual([step, init]);
});

it("ne rejoue pas un enregistrement incertain", async () => {
  const send = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", send);
  expect((await uploadStep("register", {})).status).toBe(503);
  expect(send).toHaveBeenCalledOnce();
});

it.each([["90", 4], ["91", 1]])("borne les reprises de 429 avec Retry-After de %s secondes", async (seconds, calls) => {
  vi.useFakeTimers();
  const send = vi.fn().mockResolvedValue(new Response(null, { status: 429, headers: { "Retry-After": seconds } }));
  vi.stubGlobal("fetch", send);
  const response = uploadStep("register", {});
  await vi.runAllTimersAsync();
  expect((await response).status).toBe(429);
  expect(send).toHaveBeenCalledTimes(calls);
});

it.each(["réseau", "serveur", "illisible"])("invite à vérifier la GED après une réponse incertaine (%s)", async mode => {
  const send = vi.fn();
  if (mode === "réseau") send.mockRejectedValue(new Error("interruption"));
  else send.mockResolvedValue(new Response("?", { status: mode === "serveur" ? 503 : 200 }));
  vi.stubGlobal("fetch", send);
  await expect(registerLeasePdf({})).rejects.toThrow("Vérifiez la GED");
  expect(send).toHaveBeenCalledOnce();
});

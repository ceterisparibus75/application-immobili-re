import { afterEach, expect, it, vi } from "vitest";
import { rememberNewShareToken, takeNewShareToken } from "./share-link-handoff";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("limite le transfert à une fiche, une lecture et une minute", () => {
  vi.stubGlobal("window", {});
  vi.useFakeTimers();
  rememberNewShareToken("a", "lien");
  expect(takeNewShareToken("b")).toBeNull();
  rememberNewShareToken("a", "lien");
  expect(takeNewShareToken("a")).toBe("lien");
  expect(takeNewShareToken("a")).toBeNull();
  rememberNewShareToken("a", "lien");
  vi.advanceTimersByTime(60_000);
  expect(takeNewShareToken("a")).toBeNull();
});

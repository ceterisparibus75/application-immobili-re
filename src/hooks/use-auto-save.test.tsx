import { useState } from "react";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildDraftKey, writeDraft } from "@/lib/form-draft";
import { useFormDraft } from "./use-auto-save";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { id: "u1" } }, status: "authenticated" }),
}));
vi.mock("@/providers/society-provider", () => ({
  useSociety: () => ({ activeSociety: { id: "s1" } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true) }));

const KEY = buildDraftKey({ userId: "u1", societyId: "s1", formId: "test" });

describe("useFormDraft", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useRealTimers();
  });

  it("propose le brouillon existant sans l'écraser, puis le rend à la reprise", () => {
    writeDraft(localStorage, KEY, { name: "Brouillon" });
    const { result } = renderHook(() => useFormDraft({ formId: "test", data: { name: "" }, delay: 0 }));
    expect(result.current.pendingDraft?.data).toEqual({ name: "Brouillon" });
    expect(JSON.parse(localStorage.getItem(KEY)!).data).toEqual({ name: "Brouillon" });
    let restored: { name: string } | null = null;
    act(() => { restored = result.current.restore(); });
    expect(restored).toEqual({ name: "Brouillon" });
    expect(result.current.pendingDraft).toBeNull();
  });

  it("ignore un brouillon de plus de 30 jours", () => {
    writeDraft(localStorage, KEY, { name: "Ancien" }, new Date(Date.now() - 31 * 24 * 60 * 60 * 1000));
    const { result } = renderHook(() => useFormDraft({ formId: "test", data: { name: "" } }));
    expect(result.current.pendingDraft).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("écrit la saisie après le délai et la purge à l'enregistrement réussi", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ name }) => useFormDraft({ formId: "test", data: { name }, delay: 500 }), {
      initialProps: { name: "" },
    });
    rerender({ name: "Dupont" });
    expect(result.current.isDirty).toBe(true);
    act(() => { vi.advanceTimersByTime(600); });
    expect(JSON.parse(localStorage.getItem(KEY)!).data).toEqual({ name: "Dupont" });

    act(() => { result.current.markSaved(); });
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(result.current.isDirty).toBe(false);
    act(() => { vi.advanceTimersByTime(600); });
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("ignorer supprime le brouillon trouvé", () => {
    writeDraft(localStorage, KEY, { name: "Brouillon" });
    const { result } = renderHook(() => useFormDraft({ formId: "test", data: { name: "" } }));
    act(() => { result.current.discard(); });
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(result.current.pendingDraft).toBeNull();
  });

  it("A370 : un préremplissage suivi de resetBaseline ne rend pas le formulaire modifié et n'écrit aucun brouillon", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => {
      const [name, setName] = useState("");
      const draft = useFormDraft({ formId: "test", data: { name }, delay: 500 });
      return { draft, setName };
    });
    // Préremplissage chargé après l'ouverture, dans le même lot que resetBaseline.
    act(() => {
      result.current.setName("Prérempli");
      result.current.draft.resetBaseline();
    });
    expect(result.current.draft.isDirty).toBe(false);
    act(() => { vi.advanceTimersByTime(600); });
    expect(localStorage.getItem(KEY)).toBeNull();

    // Une vraie saisie ensuite redevient « modifiée » et s'enregistre.
    act(() => { result.current.setName("Prérempli puis corrigé"); });
    expect(result.current.draft.isDirty).toBe(true);
    act(() => { vi.advanceTimersByTime(600); });
    expect(JSON.parse(localStorage.getItem(KEY)!).data).toEqual({ name: "Prérempli puis corrigé" });
  });

  it("sans resetBaseline, le même préremplissage compterait comme une saisie (témoin)", () => {
    const { result } = renderHook(() => {
      const [name, setName] = useState("");
      const draft = useFormDraft({ formId: "test", data: { name }, delay: 500 });
      return { draft, setName };
    });
    act(() => { result.current.setName("Prérempli"); });
    expect(result.current.draft.isDirty).toBe(true);
  });
});

// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DocumentScope } from "./document-scope";
const state = vi.hoisted(() => ({ activeSociety: {id:"A"}, isLoading: false }));
vi.mock("@/providers/society-provider", () => ({ useSociety: () => state }));
function select(id: string) { document.cookie = "active-society-id="+id+";path=/"; }
afterEach(() => { cleanup(); select(""); state.activeSociety.id="A"; });
function view(id: string, click = vi.fn()) {
  return <DocumentScope societyId={id}><button onClick={click}>Dossier {id}</button><input defaultValue={id}/></DocumentScope>;
}
it("masque compteur et liste si l’en-tête diffère", () => {
  select("B"); render(view("B"));
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByRole("alert")).toBeTruthy();
});
it("retire les données au retour sur un onglet périmé", () => {
  select("A"); render(view("A")); expect(screen.getByRole("button")).toBeTruthy();
  select("B"); fireEvent(window, new Event("pageshow"));
  expect(screen.queryByRole("button")).toBeNull();
});
it("refuse le clic avant notification du deuxième onglet", () => {
  select("A"); const click=vi.fn(); render(view("A", click));
  select("B"); fireEvent.click(screen.getByRole("button"));
  expect(click).not.toHaveBeenCalled();
});
it("ne reprend pas le brouillon de la société précédente", () => {
  select("A"); const ui=render(view("A"));
  fireEvent.change(screen.getByRole("textbox"), {target:{value:"A brouillon"}});
  select("B"); state.activeSociety.id="B"; ui.rerender(view("B"));
  expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("B");
});
it("ne montre rien sans choix explicite", () => {
  select(""); render(view("A")); expect(screen.queryByRole("button")).toBeNull();
});

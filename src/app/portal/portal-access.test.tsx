import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Login from "./login/page";
import Activate from "./activate/page";
import { PortalNavigation } from "./portal-navigation";

const state = vi.hoisted(() => ({ path: "/portal/tickets/fiche", open: vi.fn() }));
vi.mock("./open-dashboard", () => ({ openDashboard: state.open }));
vi.mock("next/navigation", () => ({ usePathname: () => state.path }));
const api = vi.fn();
const answer = (data: unknown, status = 200) => ({ ok: status === 200, status, json: async () => data });
const email = "alice@example.test";
const field = () => screen.getByLabelText("Adresse email");
const code = () => screen.getByLabelText(/^Code (de connexion|d’activation)/);
const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
const button = (name: string) => screen.getByRole("button", {name});
const click = (name: string) => fireEvent.click(button(name));
const payload = (i: number) => JSON.parse(api.mock.calls[i][1].body);
async function request() {
  render(<Login />);
  type(field(), email);
  api.mockResolvedValueOnce(answer({codeSent:true}));
  click("Recevoir mon code");
  await screen.findByLabelText("Code de connexion");
}
async function choose() {
  await request();
  type(code(),"001234");
  api.mockResolvedValueOnce(answer({ticket:"fiction",choices:["Atlas","Boreal"]}));
  click("Se connecter");
  return screen.findByLabelText("Dossier locataire");
}
beforeEach(() => {
  state.path = "/portal/tickets/fiche";
  state.open.mockClear();
  api.mockReset();
  vi.stubGlobal("fetch",api);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("identifie la rubrique d’une fiche sans confusion de préfixe", () => {
  const view = render(<PortalNavigation />);
  expect(screen.getAllByRole("link")).toHaveLength(8);
  expect(screen.getByRole("link",{name:"Demandes"})).toHaveAttribute("aria-current","page");
  state.path = "/portal/tickets-autres";
  view.rerender(<PortalNavigation />);
  expect(view.container.querySelector("[aria-current]")).toBeNull();
});
it("referme par Échap et rend le focus", () => {
  render(<PortalNavigation />);
  const toggle = button("Demandes Rubriques");
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded","true");
  fireEvent.keyDown(screen.getAllByRole("link")[1],{key:"Escape"});
  expect(toggle).toHaveFocus();
  expect(toggle).toHaveAttribute("aria-expanded","false");
});
it("referme le menu après changement de rubrique", () => {
  const view = render(<PortalNavigation />);
  click("Demandes Rubriques");
  state.path = "/portal/charges";
  view.rerender(<PortalNavigation />);
  expect(button("Charges Rubriques")).toHaveAttribute("aria-expanded","false");
});
it("demande explicitement un code, masque l’adresse et guide le focus", async () => {
  await request();
  expect(api.mock.calls[0][0]).toBe("/api/portal/login");
  expect(payload(0)).toEqual({email});
  expect(screen.getByText(/a•••@example.test/)).toBeVisible();
  expect(document.body.textContent).not.toContain(email);
  expect(code()).toHaveFocus();
});
it("accepte les zéros initiaux et le collage espacé sans soumission automatique", async () => {
  await request(); type(code(),"00 12-34");
  expect(code()).toHaveValue("001234");
  expect(screen.getByText("Six chiffres saisis.")).toBeVisible();
  expect(api).toHaveBeenCalledTimes(1);
  api.mockResolvedValueOnce(answer({success:true}));
  click("Se connecter");
  await waitFor(() => expect(state.open).toHaveBeenCalledOnce());
  expect(payload(1)).toEqual({email,code:"001234"});
});
it.each(["1234567","123xyz456"])("refuse la troncature de %s", async value => {
  await request(); type(code(),value);
  expect(code()).toHaveValue("");
  expect(button("Se connecter")).toBeDisabled();
  expect(screen.getByRole("alert")).toBeVisible();
});
it("retour à l’adresse sans nouvelle requête", async () => {
  await request(); type(code(),"123"); click("Changer d’adresse email");
  expect(field()).toHaveFocus();
  expect(field()).toHaveValue(email);
  expect(api).toHaveBeenCalledTimes(1);
});
it("aucun dossier par défaut puis confirmation de l’index choisi", async () => {
  const select = await choose();
  expect(select).toHaveFocus();
  expect(button("Ouvrir le dossier")).toBeDisabled();
  fireEvent.submit(select.closest("form")!);
  expect(api).toHaveBeenCalledTimes(2);
  type(select,"1");
  expect(screen.getByText(/Dossier à ouvrir · Boreal/)).toBeVisible();
  api.mockResolvedValueOnce(answer({success:true}));
  click("Ouvrir le dossier");
  await waitFor(() => expect(state.open).toHaveBeenCalledOnce());
  expect(payload(2)).toEqual({email,ticket:"fiction",index:1});
});
it("retour du choix sans exposer de référence ni relancer la demande", async () => {
  await choose(); click("Revenir à l’adresse email");
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(document.body.textContent).not.toContain("fiction");
  expect(api).toHaveBeenCalledTimes(2);
});
it("ignore un choix de dossier incomplet", async () => {
  await request(); type(code(),"123456");
  api.mockResolvedValueOnce(answer({ticket:"fiction",choices:["Atlas",null]}));
  click("Se connecter");
  expect(await screen.findByRole("alert")).toHaveTextContent("non confirmée");
  expect(screen.queryByRole("combobox")).toBeNull();
});
it("refuse une réponse d’erreur même si elle annonce un succès", async () => {
  await request(); type(code(),"123456");
  api.mockResolvedValueOnce(answer({success:true,error:"privé"},500)); click("Se connecter");
  expect(await screen.findByRole("alert")).not.toHaveTextContent("privé");
  expect(state.open).not.toHaveBeenCalled();
});
it("efface un code refusé", async () => {
  await request(); type(code(),"123456");
  api.mockResolvedValueOnce(answer({},400)); click("Se connecter");
  await screen.findByRole("alert");
  expect(code()).toHaveValue("");
  expect(code()).toHaveFocus();
});
it("respecte la limite de demandes sans nouvelle tentative", async () => {
  render(<Login />); type(field(),email);
  api.mockResolvedValueOnce(answer({error:"Trop de codes demandés pour cette adresse. Réessayez dans une heure."},429));
  click("Recevoir mon code");
  expect(await screen.findByRole("alert")).toHaveTextContent("une heure");
  expect(api).toHaveBeenCalledOnce();
});
it("rend la main après un délai sans réessayer", async () => {
  vi.useFakeTimers();
  render(<Login />); type(field(),email);
  api.mockImplementationOnce((_, options) => new Promise((_,reject) => options.signal.addEventListener("abort",()=>reject(Error()))));
  click("Recevoir mon code");
  await act(async () => { await vi.advanceTimersByTimeAsync(20001); });
  expect(screen.getByRole("alert")).toHaveTextContent("Délai dépassé");
  expect(button("Recevoir mon code")).toBeEnabled();
  expect(api).toHaveBeenCalledOnce();
});
it("bloque une double soumission et ignore la réponse après départ", async () => {
  const view = render(<Activate />);
  type(field(),email); type(code(),"123456");
  let done!: (value: unknown) => void;
  api.mockReturnValueOnce(new Promise(resolve => {done=resolve;}));
  const form = field().closest("form")!;
  fireEvent.submit(form); fireEvent.submit(form);
  expect(api).toHaveBeenCalledOnce();
  view.unmount();
  expect(api.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => done(answer({success:true})));
  expect(state.open).not.toHaveBeenCalled();
});
it("invalide le code d’activation au changement d’adresse", () => {
  render(<Activate />); type(field(),email); type(code(),"123456"); type(field(),"bob@example.test");
  expect(code()).toHaveValue("");
  expect(button("Activer mon espace")).toBeDisabled();
});
it("active uniquement sur réponse confirmée de la route dédiée", async () => {
  render(<Activate />); type(field(),email); type(code(),"12-34-56");
  api.mockResolvedValueOnce(answer({success:true})); click("Activer mon espace");
  await waitFor(() => expect(state.open).toHaveBeenCalledOnce());
  expect(api.mock.calls[0][0]).toBe("/api/portal/activate");
  expect(payload(0)).toEqual({email,code:"123456"});
});
it("guide vers le gestionnaire en cas de limite d’activation", async () => {
  render(<Activate />); type(field(),email); type(code(),"123456");
  api.mockResolvedValueOnce(answer({},429)); click("Activer mon espace");
  expect(await screen.findByRole("alert")).toHaveTextContent("gestionnaire");
  expect(state.open).not.toHaveBeenCalled();
});
it("ferme la navigation après un appui extérieur même sans focus", () => {
  render(<PortalNavigation />);
  const toggle = button("Demandes Rubriques");
  fireEvent.click(toggle);
  fireEvent.pointerDown(document.body);
  expect(toggle).toHaveAttribute("aria-expanded","false");
});
it("permet une reprise manuelle après une interruption sans perdre l’adresse", async () => {
  render(<Login />); type(field(),email);
  api.mockRejectedValueOnce(Error("détail non destiné au locataire"));
  click("Recevoir mon code");
  expect(await screen.findByRole("alert")).toHaveTextContent("Réponse non confirmée");
  expect(field()).toHaveValue(email);
  expect(api).toHaveBeenCalledOnce();
  api.mockResolvedValueOnce(answer({codeSent:true}));
  click("Recevoir mon code");
  await screen.findByLabelText("Code de connexion");
  expect(api).toHaveBeenCalledTimes(2);
});
it("une aide consultée ne déclenche aucun envoi", () => {
  render(<Activate />);
  fireEvent.click(screen.getByText("Besoin d’un code d’activation ?"));
  expect(screen.getByText(/contactez votre gestionnaire/)).toBeVisible();
  expect(screen.getByRole("link")).toHaveAttribute("href","/portal/login");
  expect(api).not.toHaveBeenCalled();
});

it("respecte le délai réseau sans renvoyer le code automatiquement", async () => {
  await request(); type(code(),"001234");
  vi.useFakeTimers();
  api.mockResolvedValueOnce({...answer({},429),headers:new Headers({"Retry-After":"3"})});
  await act(async () => { click("Se connecter"); });
  expect(button("Se connecter")).toBeDisabled();
  expect(code()).toHaveValue("001234");
  expect(screen.getByRole("timer")).toHaveTextContent("3 s");
  act(()=>vi.advanceTimersByTime(3000));
  expect(button("Se connecter")).toBeEnabled();
  expect(api).toHaveBeenCalledTimes(2);
});
it("n’utilise pas un ticket de choix après un refus réseau", async () => {
  type(await choose(),"1");
  api.mockResolvedValueOnce({...answer({},429),headers:new Headers({"Retry-After":"300"})});
  click("Ouvrir le dossier");
  await screen.findByRole("timer");
  expect(screen.queryByLabelText("Dossier locataire")).toBeNull();
  expect(field()).toHaveValue(email);
  expect(button("Recevoir mon code")).toBeDisabled();
  expect(state.open).not.toHaveBeenCalled();
});

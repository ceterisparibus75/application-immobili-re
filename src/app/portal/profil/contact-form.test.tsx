import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {ProfileContactForm} from "./_form";
const save=vi.hoisted(()=>vi.fn());
vi.mock("@/actions/portal-tenant",()=>({updatePortalTenantContact:save}));
const props={phone:"0100000000",mobile:"0600000000",address:"Rue test"};
const show=()=>render(<ProfileContactForm {...props}/>);
const change=(v:string)=>fireEvent.change(screen.getByLabelText("Mobile"),{target:{value:v}});
const click=(s:RegExp)=>fireEvent.click(screen.getByRole("button",{name:s}));
const review=()=>click(/Vérifier les changements/);
const confirm=()=>click(/Confirmer les changements/);
beforeEach(()=>save.mockReset().mockResolvedValue({success:true}));
afterEach(cleanup);
it("01 distingue la société et la personne physique",()=>{
  const v=show();expect(screen.getByLabelText("Adresse personnelle")).toBeTruthy();
  v.rerender(<ProfileContactForm {...props} company/>);expect(screen.getByLabelText("Adresse de la société")).toBeTruthy();
});
it("02 n’envoie que le champ changé après normalisation",async()=>{
  show();change(" 0600000000 ");review();expect(save).not.toHaveBeenCalled();
  change(" 0700000000 ");review();confirm();await screen.findByText(/Coordonnées enregistrées/);
  expect(save).toHaveBeenCalledWith({mobile:"0700000000"});
});
it("03 refuse une suppression silencieuse lors d’une autre modification",()=>{
  show();change("  ");fireEvent.change(screen.getByLabelText(/fixe/),{target:{value:"012"}});
  expect(screen.getByRole("alert").textContent).toContain("supprimé");review();expect(save).not.toHaveBeenCalled();
});
it("04 identifie le champ dépassant les bornes ou contenant un chevron",()=>{
  show();change("x".repeat(41));expect(screen.getByText(/41 \/ 40/)).toBeTruthy();
  change("<");expect(screen.getByText(/Retirez les chevrons/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/personnelle/),{target:{value:"x".repeat(501)}});
  expect(screen.getAllByRole("alert")).toHaveLength(2);
});
it("05 rétablit une valeur sans perdre les autres",()=>{
  show();change("07");fireEvent.change(screen.getByLabelText(/fixe/),{target:{value:"03"}});
  click(/Rétablir · Mobile/);expect(screen.getByDisplayValue("03")).toBeTruthy();expect(screen.getByDisplayValue(props.mobile)).toBeTruthy();
});
it("06 annule tout le brouillon puis isole un nouveau dossier",()=>{
  const v=show();change("07");click(/Annuler/);expect(screen.getByDisplayValue(props.mobile)).toBeTruthy();
  change("08");v.rerender(<ProfileContactForm key="B" {...props} mobile="09"/>);expect(screen.queryByDisplayValue("08")).toBeNull();
});
it("07 invalide la relecture dès une nouvelle saisie",()=>{
  show();change("07");review();expect(screen.getByText(/Avant · 060/)).toBeTruthy();expect(screen.getByText(/Après · 07/)).toBeTruthy();
  change("08");expect(screen.queryByText(/Après · 07/)).toBeNull();expect(save).not.toHaveBeenCalled();
});
it("08 empêche une double soumission et fige les champs en cours",async()=>{
  let done!:(v:unknown)=>void;
  save.mockReturnValue(new Promise(resolve=>{done=resolve;}));
  show();change("07");review();confirm();
  fireEvent.submit(screen.getByLabelText("Mobile").closest("form")!);
  expect(save).toHaveBeenCalledTimes(1);expect(screen.getByLabelText("Mobile")).toBeDisabled();
  done({success:true});await screen.findByText(/Coordonnées enregistrées/);
});
it("09 conserve les changements après refus ou réponse interrompue",async()=>{
  save.mockResolvedValueOnce({success:false}).mockRejectedValueOnce(Error());
  show();change("07");review();confirm();await screen.findByText(/non confirmée/);
  expect(screen.getByDisplayValue("07")).toBeTruthy();confirm();await screen.findByText(/Réponse interrompue/);
  expect(screen.getByRole("link").getAttribute("href")).toBe("/portal/profil");
});
it("10 utilise la dernière valeur confirmée pour les annulations suivantes",async()=>{
  show();change("07");review();confirm();await waitFor(()=>expect(screen.getByText(/enregistrées · Mobile/)).toBeTruthy());
  change("08");click(/Annuler/);expect(screen.getByDisplayValue("07")).toBeTruthy();
});

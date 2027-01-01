import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {act,cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import Page from "./page";

const fx=vi.hoisted(()=>({read:vi.fn(),write:vi.fn(),verify:vi.fn()}));
vi.mock("@/providers/society-provider",()=>({useSociety:()=>({activeSociety:{id:"atlas"}})}));
vi.mock("next/navigation",()=>({useSearchParams:()=>new URLSearchParams()}));
vi.mock("@/actions/lease-desk",()=>({readDesk:fx.read,attachDesk:fx.write,verifyDesk:fx.verify}));
const data=(name="Fictif",owner="a")=>({owner,revision:"rev",sites:[],targets:[],balances:[],entries:[],charges:[],
  docs:[{id:"d",name,slot:"Autre",sourceStamp:"x",buildingId:"",stamp:"s",version:1,nominal:120}]});
let connected=true;
function signal(on:boolean){
  connected=on;
  fireEvent(window,new Event(on?"online":"offline"));
}
const ready=()=>screen.findByText(/Fictif · v1/);
beforeEach(()=>{
  vi.resetAllMocks();connected=true;
  vi.spyOn(window.navigator,"onLine","get").mockImplementation(()=>connected);
  document.cookie="active-society-id=atlas; path=/";
  fx.read.mockResolvedValue(data());
});
afterEach(()=>{cleanup();vi.restoreAllMocks();document.cookie="active-society-id=; max-age=0; path=/";});
it("masque les informations et regroupe les retours rapprochés en une lecture",async()=>{
 render(<Page/>);await ready();
 signal(false);expect(screen.queryByText(/Fictif · v1/)).toBeNull();
 expect(screen.getByText(/Hors connexion/)).toBeTruthy();
 signal(true);signal(false);signal(true);await ready();
 expect(fx.read).toHaveBeenCalledTimes(2);expect(fx.write).not.toHaveBeenCalled();
});
it("démarre hors ligne sans lire et reprend quand le réseau revient",async()=>{
 connected=false;render(<Page/>);await screen.findByText(/Hors connexion/);expect(fx.read).not.toHaveBeenCalled();
 signal(true);await ready();expect(fx.read).toHaveBeenCalledOnce();
});
it("ignore une réponse tardive lors de la coupure",async()=>{
 let finish!:(d:ReturnType<typeof data>)=>void;
 fx.read.mockReturnValueOnce(new Promise(r=>{finish=r;}));
 render(<Page/>);await waitFor(()=>expect(fx.read).toHaveBeenCalledOnce());signal(false);await act(async()=>finish(data("Ancienne")));
 expect(screen.queryByText(/Ancienne/)).toBeNull();
 signal(true);await ready();
});
it("distingue une panne réseau du retrait du droit",async()=>{
 fx.read.mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce(null);
 render(<Page/>);await screen.findByText(/Lecture interrompue/);
 fireEvent.click(screen.getByText("Réessayer"));await screen.findByText(/Accès indisponible/);
 expect(screen.queryByText(/Fictif · v1/)).toBeNull();expect(fx.write).not.toHaveBeenCalled();
});
it("écarte la correction locale si le gestionnaire a changé",async()=>{
 render(<Page/>);await ready();
 fireEvent.change(screen.getByLabelText(/Nominal/),{target:{value:"129"}});
 expect(screen.getByDisplayValue("129")).toBeTruthy();
 fx.read.mockResolvedValue(data("Fictif","b"));signal(false);signal(true);await ready();
 expect(screen.queryByDisplayValue("129")).toBeNull();expect(screen.getByDisplayValue("120")).toBeTruthy();
});
it("ne réutilise pas la réponse de comparaison perdue",async()=>{
 let finish!:(d:object)=>void;
 fx.verify.mockReturnValueOnce(new Promise(r=>{finish=r;}));
 render(<Page/>);await ready();fireEvent.click(screen.getByText("Comparer les empreintes"));
 await waitFor(()=>expect(fx.verify).toHaveBeenCalledOnce());
 signal(false);await act(async()=>finish({d:"hash"}));signal(true);await ready();
 expect(screen.queryByText(/PDF vérifiés/)).toBeNull();expect(fx.write).not.toHaveBeenCalled();
});

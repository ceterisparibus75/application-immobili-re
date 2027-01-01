import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CommercialReview } from "./commercial-review";

vi.mock("@/actions/split-trial",()=>({splitTrial:vi.fn(),inspectSplit:vi.fn()}));
afterEach(cleanup);
const contract = { indexType: null, baseIndexQuarter: null, rentFreeMonths: null, revisionFrequency: 12 };
const view = (company: string, lease: string) =>
  <CommercialReview key={JSON.stringify([company, lease])} contract={contract} />;
const fill = (name: RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });

it("remplace la simulation individuelle et retire les résultats si la preuve disparaît", () => {
  render(view("A", "1"));
  fill(/Type de dépense/, "shared");
  expect(screen.queryByLabelText(/Provisions/)).toBeNull();
  fill(/Référence de la clause/, "C");
  fill(/effet de la clause/, "2025-01-01");
  fill(/Référence de l’avenant/, "A");
  fill(/effet de l’avenant/, "2026-01-01");
  fill(/Référence de la dépense/, "D");
  fill(/Date de la dépense/, "2026-02-01");
  fill(/Référence du justificatif/, "P");
  fill(/Premier local/, "A");
  fill(/Second local/, "B");
  fill(/Clé du premier/, "60");
  fill(/Dépense commune \(€ HT\)/, "1200");
  fill(/Taux récupérable/, "75");
  expect(screen.getByText(/Total ventilé.*900,00/)).toBeTruthy();
  expect(screen.getByText(/A .*540,00/)).toBeTruthy();
  expect(screen.getByText(/B .*360,00/)).toBeTruthy();
  fill(/Référence du justificatif/, "");
  expect(screen.queryByText(/Total ventilé/)).toBeNull();
  expect(screen.getByText(/Justificatif absent/)).toBeTruthy();
  fill(/Type de dépense/, "local");
  expect(screen.getByLabelText(/Provisions/)).toBeTruthy();
  expect((screen.getByLabelText(/Dépense du local/) as HTMLInputElement).value).toBe("");
});

it.each([["B", "1"], ["A", "2"]])("efface la saisie au changement de clé %s %s", (company, lease) => {
  const { rerender } = render(view("A", "1"));
  fill(/Type de dépense/, "shared");
  fill(/Référence de la clause/, "C1");
  rerender(view(company, lease));
  fill(/Type de dépense/, "shared");
  expect((screen.getByLabelText(/Référence de la clause/) as HTMLInputElement).value).toBe("");
});

it("retrouve le dossier de recette puis propose une révision liée à la version chargée", async () => {
  const {splitTrial}=await import("@/actions/split-trial");
  const file={clause:"C",effective:"2025-01-01",amendment:"A",amended:"2026-01-01",
    expense:"D",incurred:"2026-02-01",proof:"P",first:"A",second:"B",weight:"60"};
  const values={total:"1200",share:"75",vacant:"0",excluded:"0",disputed:"0",provisions:"" as const};
  vi.mocked(splitTrial).mockResolvedValueOnce({data:{file,values},revision:1}).mockResolvedValueOnce({error:"Une version existe déjà. Rechargez-la."});
  render(<CommercialReview contract={contract} trial={{societyId:"s",leaseId:"l"}}/>);
  fill(/Type de dépense/,"shared");
  fill(/Référence de la dépense/,"D");
  fireEvent.click(screen.getByText("Retrouver par référence"));
  expect(await screen.findByText(/Simulation retrouvée/)).toBeTruthy();
  expect(screen.getByText(/A .*540,00/)).toBeTruthy();
  expect(screen.getByText(/B .*360,00/)).toBeTruthy();
  fill(/Clé du premier/,"55");
  fireEvent.click(screen.getByText("Conserver en recette fictive"));
  expect(await screen.findByText(/Rechargez-la/)).toBeTruthy();
  expect(splitTrial).toHaveBeenLastCalledWith({societyId:"s",leaseId:"l",expense:"D",revision:1},
    {file:{...file,weight:"55"},values});
});

it("consulte les versions sans remplacer la saisie et efface les indices au changement de référence",async()=>{
  const {inspectSplit,splitTrial}=await import("@/actions/split-trial");
  vi.mocked(splitTrial).mockClear();
  const file={clause:"C",effective:"2025-01-01",amendment:"A",amended:"2026-01-01",
    expense:"D",incurred:"2026-02-01",proof:"P",first:"A",second:"B",weight:"35"};
  const values={total:"2400",share:"80",vacant:"0",excluded:"0",disputed:"0",provisions:"" as const};
  vi.mocked(inspectSplit).mockResolvedValueOnce({
    versions:[2,1].map(revision=>({revision,file:revision===1?{...file,first:"Ancien"}:file,values:revision===1?{...values,total:"2000"}:values,recorded:"2026-03-01T10:00:00Z"})),
    matches:[{expense:"Autre",revision:1,total:"2500",date:file.incurred,same:["justificatif"],different:["référence","montant"]}],
    limited:false,next:undefined,
  });
  render(<CommercialReview contract={contract} trial={{societyId:"s",leaseId:"l"}}/>);
  fill(/Type de dépense/,"shared");
  fill(/Référence de la dépense/,"D");
  fireEvent.click(screen.getByText("Comparer et consulter les versions"));
  expect(await screen.findByText(/Version 2 · courante/)).toBeTruthy();
  expect(screen.getByText(/Variation ventilée.*320,00/)).toBeTruthy();
  expect(screen.getByText(/Ajout · A · 672/)).toBeTruthy();
  expect(screen.getByText(/Retrait · Ancien · -560/)).toBeTruthy();
  expect(screen.getByText(/Modification · B · 208/)).toBeTruthy();
  expect(screen.getByText(/Version 1 · antérieure/)).toBeTruthy();
  expect(screen.getByText(/Différences · référence, montant/)).toBeTruthy();
  expect(screen.getByText(/Concordances · justificatif/)).toBeTruthy();
  expect((screen.getByLabelText(/Référence du justificatif/) as HTMLInputElement).value).toBe("");
  expect(splitTrial).not.toHaveBeenCalled();
  fill(/Référence de la dépense/,"E");
  expect(screen.queryByText(/Version 2 · courante/)).toBeNull();
});

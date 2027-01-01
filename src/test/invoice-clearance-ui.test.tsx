// @vitest-environment jsdom
import {render,fireEvent,screen,cleanup,waitFor} from "@testing-library/react";
import {it,expect,vi,afterEach} from "vitest";
import {InvoiceClearance} from "@/app/(app)/facturation/[id]/_components/invoice-clearance";
import {reviewInvoice} from "@/actions/invoice-clearance";
import {paymentText} from "@/lib/late-payment-mentions";

vi.mock("next/navigation",()=>({useRouter:()=>({refresh:vi.fn()})}));
vi.mock("@/actions/invoice-clearance",()=>({reviewInvoice:vi.fn(async()=>true)}));
const props={societyId:"s",id:"piece",version:"v1",canWrite:true,identified:true};
afterEach(cleanup);
it("aucun choix présélectionné, confirmation explicite, sans envoi",async()=>{
  render(<InvoiceClearance {...props}/>);
  const selects=screen.getAllByRole("combobox");
  for (const select of selects) expect((select as HTMLSelectElement).value).toBe("");
  ["professional","business","standard"].forEach((value,i)=>fireEvent.change(selects[i],{target:{value}}));
  fireEvent.change(screen.getByRole("textbox"),{target:{value:"PIECE-1"}});
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByText("Valider sans envoyer"));
  await waitFor(()=>expect(reviewInvoice).toHaveBeenCalledWith("s","piece","v1",{
    quality:"professional",operation:"business",clause:"standard",verified:true,evidence:"PIECE-1",
  }));
});
it.each([{canWrite:false},{identified:false}])("aucune commande en cas de restriction %j",override=>{
  render(<InvoiceClearance {...props} {...override}/>);
  expect(screen.queryByRole("button")).toBeNull();
});
it("une même opération mixte reprend le choix documenté",()=>{
  const data={invoiceType:"APPEL_LOYER",isAvoir:false,leaseType:"MIXTE",buyer:{siren:"123456789"}};
  expect(paymentText({...data,reviewedPayment:"professional"})).toContain("40 €");
  expect(paymentText({...data,reviewedPayment:"excluded"})).not.toContain("40 €");
});

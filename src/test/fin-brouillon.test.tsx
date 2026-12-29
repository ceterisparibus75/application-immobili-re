import {act,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {expect,vi,it} from "vitest";
import {QueueRefresh} from "@/app/(app)/a-traiter/_components/queue-refresh";
import {WorkItemRow} from "@/app/(app)/a-traiter/_components/work-item-row";
const refresh=vi.fn();
vi.mock("next/navigation",()=>({useRouter:()=>({refresh})}));
vi.mock("@/actions/work-items",()=>({assignWorkItem:vi.fn(),setWorkItemState:vi.fn()}));
it("13 → 13, veille répétée pendant un motif puis une seule actualisation",async()=>{
 render(<div><QueueRefresh societyId="s" assigned={13} version="initial" panel={false}/>
 <WorkItemRow societyId="s" canAct members={[]} item={{
 itemKey:"diagnostic_expiring:diag-13",type:"diagnostic_expiring",typeLabel:"Diagnostic",title:"DPE",
 subtitle:"Atlas",href:"/patrimoine/immeubles/atlas",urgency:"action",dueLabel:null,dueTone:"neutral",
 amountLabel:null,personalStatus:null,personalReason:null,assignmentId:"a",assignedToName:"Bob",assignedToMe:true}}/></div>);
 fireEvent.click(screen.getByLabelText("Autres options de suivi"));
 fireEvent.click(screen.getByText("Ignorer"));
 const draft=screen.getByLabelText("Motif pour ignorer la tâche");
 fireEvent.change(draft,{target:{value:"Vérifier Atlas"}});
 for(let i=0;i<2;i++)act(()=>{window.dispatchEvent(new CustomEvent("work-queue:assignments",
 {detail:{assigned:13,societyId:"s",version:"échange"}}))});
 expect(draft).toHaveValue("Vérifier Atlas");
 expect(screen.getByRole("status")).toBeVisible();
 expect(refresh).not.toHaveBeenCalled();
 fireEvent.click(screen.getByText("Annuler"));
 await waitFor(()=>expect(refresh).toHaveBeenCalledTimes(1));
});

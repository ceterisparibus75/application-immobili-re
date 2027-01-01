// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ExpertReportUploader } from "./expert-report-uploader";
import { reviewReasons, reportWarning } from "@/lib/valuation/report-review";
const { upload, warning, success } = vi.hoisted(()=>({upload:vi.fn(),warning:vi.fn(),success:vi.fn()}));
vi.mock("@/actions/valuation",()=>({uploadExpertReport:upload}));
vi.mock("sonner",()=>({toast:{success,warning,error:vi.fn()}}));
afterEach(()=>{cleanup();vi.clearAllMocks();});

it.each([reviewReasons.pages, reportWarning({error:"échec",reviewReason:"mixed",reviewPages:[2,5]})!])(
  "avertit dès le dépôt et à la réouverture de la fiche (%s)",async(message)=>{
  upload.mockResolvedValue({success:true,data:{id:"r",warning:message}});
  const view=render(<ExpertReportUploader valuationId="v" societyId="s" reports={[]} />);
  fireEvent.click(screen.getByText("Importer un rapport"));
  fireEvent.submit(screen.getByText("Importer").closest("form")!);
  await waitFor(()=>expect(warning).toHaveBeenCalledWith("Fiche créée sans analyse",{description:message}));
  expect(success).not.toHaveBeenCalled();
  view.rerender(<ExpertReportUploader valuationId="v" societyId="s" reports={[{
    id:"r",expertName:"Expert fictif",reportReference:null,fileName:"fictif.pdf",reportDate:new Date(),
    warning:message,estimatedValue:null,methodology:null,createdAt:new Date(),
  }]} />);
  expect(screen.getByRole("status").textContent).toContain(message);
});

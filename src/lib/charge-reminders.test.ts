import {it,expect,vi} from "vitest";
import {prismaMock} from "@/test/mocks/prisma";
import {annualReminders} from "./charge-reminders";
import {notifyRecipientsOnce} from "./notifications-internal";
vi.mock("./notifications-internal",()=>({notifyRecipientsOnce:vi.fn(async()=>1)}));
it("regroupe par immeuble et relance les anciens contrôles ouverts, sans les décomptes terminés",async()=>{
  const lease={id:"l",societyId:"s",lot:{building:{societyId:"s",id:"b"}},status:"EN_COURS",startDate:new Date("2023-01-01"),
    chargeYearReviews:[{fiscalYear:2024,status:"CHECK"},{fiscalYear:2023,status:"EXTERNAL",payment:"PAID"}],
    chargeRegularizations:[{fiscalYear:2025}]};
  prismaMock.lease.findMany.mockResolvedValue([lease,{...lease,id:"l2"}] as never);
  prismaMock.userSociety.findMany.mockResolvedValue([{userId:"u"}] as never);
  prismaMock.society.findUnique.mockResolvedValue({ownerId:"o"} as never);
  expect(await annualReminders(new Date("2026-10-01"))).toBe(1);
  expect(notifyRecipientsOnce).toHaveBeenCalledWith(expect.objectContaining({societyId:"s",userIds:["u","o"],link:expect.stringContaining("year=2024&buildingId=b")}));
});

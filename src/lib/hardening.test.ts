import {beforeEach, expect, it, vi} from "vitest";
import {prismaMock} from "@/test/mocks/prisma";
import {sessionCurrent} from "./session-version";
import {adminGrantError} from "./admin-grant";
import {trustedIp} from "./trusted-ip";
import {applyStripe,planStripe} from "./stripe-delay";
const mocks=vi.hoisted(()=>({password:vi.fn(),recent:vi.fn(),send:vi.fn(),deauthorize:vi.fn()}));
vi.mock("./bank-change",()=>({verifyUserPassword:mocks.password}));
vi.mock("./security-alerts",()=>({recentAdminRefusal:mocks.recent,securityAlertRecipients:async()=>["test@example.test"],alertStripeConnectChange:async()=>1}));
vi.mock("./email",()=>({sendSecurityAlertEmail:mocks.send}));
vi.mock("./stripe-connect",()=>({deauthorizeConnectAccount:mocks.deauthorize}));
vi.mock("./audit",()=>({createAuditLog:vi.fn()}));
beforeEach(()=>{mocks.password.mockResolvedValue(null);mocks.recent.mockResolvedValue(null);});
it("une ancienne session est refusée après changement de mot de passe",async()=>{
 prismaMock.user.findUnique.mockResolvedValue({isActive:true,sessionVersion:1} as never);
 expect(await sessionCurrent("u",undefined)).toBe(false);
 expect(await sessionCurrent("u",0)).toBe(false);
 expect(await sessionCurrent("u",1)).toBe(true);
 prismaMock.user.findUnique.mockResolvedValue({isActive:false,sessionVersion:1} as never);
 expect(await sessionCurrent("u",1)).toBe(false);
});
it.each(["ADMIN_SOCIETE","SUPER_ADMIN"])("nomination %s avec authentification et ancienneté",async role=>{
 expect(await adminGrantError("u","s",role)).toBeTruthy();
 mocks.password.mockResolvedValueOnce("refus");
 expect(await adminGrantError("u","s",role,"test")).toBe("refus");
 mocks.recent.mockResolvedValueOnce("attendre");
 expect(await adminGrantError("u","s",role,"test")).toBe("attendre");
 expect(await adminGrantError("u","s",role,"test")).toBeNull();
});
it("l’adresse de la plateforme prévaut",()=>{
 expect(trustedIp(new Headers({"x-vercel-forwarded-for":"192.0.2.1","x-real-ip":"192.0.2.2"}))).toBe("192.0.2.1");
 expect(trustedIp(new Headers({"x-real-ip":"invalide"}))).toBeUndefined();
});
it("Stripe attend la notification et au moins 48 h",async()=>{
 prismaMock.stripeFollowUp.findUnique.mockResolvedValue(null);
 mocks.send.mockResolvedValueOnce({success:false});
 expect(await planStripe("s","u","acct_test")).toBeTruthy();
 expect(prismaMock.society.updateMany).not.toHaveBeenCalled();
 mocks.send.mockResolvedValueOnce({success:true});
 prismaMock.society.updateMany.mockResolvedValue({count:1});
 const now=Date.now();
 expect(await planStripe("s","u","acct_test")).toBeNull();
 expect(+(prismaMock.society.updateMany.mock.calls[0][0].data.stripePendingAt as Date)).toBeGreaterThanOrEqual(now+48*3600000);
});
it("un échec distant reste à réessayer",async()=>{
 prismaMock.society.findMany.mockResolvedValue([]);
 prismaMock.stripeFollowUp.findMany.mockResolvedValue([{id:"job",disconnectId:"acct_test"}] as never);
 prismaMock.stripeFollowUp.updateMany.mockResolvedValue({count:1});
 mocks.deauthorize.mockRejectedValueOnce(Error("offline"));
 expect(await applyStripe()).toBe(1);
 expect(mocks.deauthorize).toHaveBeenCalledWith("acct_test","job");
 expect(prismaMock.stripeFollowUp.delete).not.toHaveBeenCalled();
});

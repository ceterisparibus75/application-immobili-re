/* eslint-disable @typescript-eslint/no-explicit-any -- reproductions reprises telles quelles de l'audit A532 à A534 */
/**
 * Audit A532 à A534 (16/12/2026) : reproductions reprises de l'audit, attentes
 * inversées (le défaut constaté doit avoir disparu). Stripe simulé : aucun appel réseau.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { mockAuthSession } from "@/test/helpers"
import { UserRole } from "@/generated/prisma/client"
import { prismaMock } from "@/test/mocks/prisma"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))
const stripeApi = vi.hoisted(() => ({
  customersCreate: vi.fn(),
  subscriptionsList: vi.fn(),
  sessionsList: vi.fn(),
}))
vi.mock("@/lib/stripe", () => ({
  getStripe: vi.fn(() => ({
    customers: { create: stripeApi.customersCreate, update: vi.fn() },
    subscriptions: { list: stripeApi.subscriptionsList, retrieve: retrieveStripe, update: updateStripe },
    checkout: { sessions: { list: stripeApi.sessionsList } },
  })),
  createCheckoutSession: vi.fn().mockResolvedValue("https://checkout.stripe.com/test"),
  createCustomerPortalSession: vi.fn(),
  expireOpenCheckoutSessions: vi.fn().mockResolvedValue(0),
  PLANS: {
    STARTER: { name: "Starter", maxLots: 20, maxSocieties: 1, maxUsers: 2, features: [] },
    PRO: { name: "Pro", maxLots: 50, maxSocieties: 3, maxUsers: 5, features: [] },
    ENTERPRISE: { name: "Enterprise", maxLots: -1, maxSocieties: -1, maxUsers: -1, features: [] },
  },
  PRICE_IDS: { STARTER: { monthly: "price_starter_m", yearly: "" }, PRO: { monthly: "price_pro_m", yearly: "" }, ENTERPRISE: { monthly: "price_ent_m", yearly: "" } },
  planIdFromPriceId: vi.fn(() => null),
}))

import { changeSubscriptionPlan } from "@/actions/subscription"
import { createCheckoutSession } from "@/lib/stripe"

const row = (societyId: string, extra: Record<string, unknown> = {}) => ({
  id: `row-${societyId}`, societyId, planId: "STARTER", status: "CANCELED", stripeCustomerId: null, stripeSubscriptionId: null,
  stripePriceId: null, trialEnd: null, trialUsed: true, currentPeriodEnd: null, cancelAt: null, ...extra,
})

beforeEach(() => {
  vi.mocked(createCheckoutSession).mockClear()
  stripeApi.customersCreate.mockResolvedValue({ id: "cus_B" })
  stripeApi.subscriptionsList.mockResolvedValue({ data: [] })
  stripeApi.sessionsList.mockResolvedValue({ data: [] })
})
const {retrieveStripe,updateStripe}=vi.hoisted(()=>({retrieveStripe:vi.fn(),updateStripe:vi.fn()}))
vi.mock('@/lib/plan-limits',async original=>await original())
vi.mock('@/lib/public-api/access-cache',()=>({invalidateApiAccessCache:vi.fn()}))
import {previewPlanChange,previewCancellation} from '@/actions/subscription'
import {checkSubscriptionActive,getLotQuota} from '@/lib/plan-limits'
import { resetStripeRefreshThrottle as resetStripeRefreshThrottleForTests } from "@/lib/plan-limits";
// Relectures Stripe limitées par intervalle (relecture R13) : remises à zéro entre les tests.
beforeEach(() => resetStripeRefreshThrottleForTests());
const end=new Date("2027-01-31T12:00Z")
const active=(id:string,planId="PRO")=>row(id,{planId,status:"ACTIVE",stripeSubscriptionId:"sub_"+id,stripeCustomerId:"cus_"+id,currentPeriodEnd:end})
function install(subs:any[],lots=[1,1,1]){
 mockAuthSession(UserRole.ADMIN_SOCIETE,"A")
 const db=prismaMock
 const rows=()=>subs.map((x,i)=>({id:x.societyId,ownerId:"user-1",name:"SCI "+x.societyId,createdAt:new Date(2025,i,1),isDemo:false,proprietaire:null,subscription:x}))
 db.society.findUnique.mockImplementation((async(q:any)=>rows().find(x=>x.id===q.where.id)) as any)
 db.society.findMany.mockImplementation((async()=>rows()) as any)
 db.subscription.findUnique.mockImplementation((async(q:any)=>subs.find(x=>x.societyId===q.where.societyId)) as any)
 db.subscription.findMany.mockImplementation((async(q:any)=>subs.filter(x=>q.where.societyId.in.includes(x.societyId))) as any)
 db.userSociety.findMany.mockResolvedValue(rows().map(x=>({societyId:x.id})) as any)
 db.lot.count.mockImplementation((async(q:any)=>lots[subs.findIndex(x=>x.societyId===q.where.building.societyId)]) as any)
 db.userSociety.count.mockResolvedValue(1)
 db.$transaction.mockImplementation((async(f:any)=>f(db)) as any)
 db.subscription.update.mockImplementation((async(q:any)=>Object.assign(subs.find(x=>x.societyId===q.where.societyId),q.data)) as any)
 retrieveStripe.mockReset()
 updateStripe.mockReset()
}
describe("audit A532 à A534", () => {
it("A532 : deux résiliations à la même échéance — l'aperçu de résiliation signale les trois sociétés", async () => {
 const subs=[active("A"),{...active("B"),cancelAt:end},row("C")]
 install(subs)
 const preview=await previewCancellation("A")
 expect(preview.success).toBe(true)
 expect(preview.data?.readOnlySocieties).toEqual(["SCI A","SCI B","SCI C"])
 // État final réel : les trois sociétés passent bien en lecture seule.
 Object.assign(subs[0],{status:"CANCELED",stripeSubscriptionId:null})
 Object.assign(subs[1],{status:"CANCELED",stripeSubscriptionId:null})
 const after=await Promise.all(["A","B","C"].map(checkSubscriptionActive))
 expect(after.map(a=>a.active)).toEqual([false,false,false])
})
it("A532 : sans autre fin programmée, l'autre contrat continue de couvrir — aucune société signalée", async () => {
 const subs=[active("A"),active("B"),row("C")]
 install(subs)
 const preview=await previewCancellation("A")
 expect(preview.data?.readOnlySocieties).toEqual([])
})
it("A533 : réabonnement Pro refusé si une société qui deviendrait couverte dépasse les lots de la formule", async () => {
 const subs=[active("A","ENTERPRISE"),row("B")]
 install(subs,[2,75])
 const avant=await previewPlanChange("A","PRO")
 expect(avant.data?.blocked).toBe(true)
 Object.assign(subs[0],{status:"CANCELED",stripeSubscriptionId:null})
 const reprise=await previewPlanChange("A","PRO")
 expect(reprise.data?.blocked).toBe(true)
 expect(reprise.data?.messages.join(" ")).toContain("« SCI B » : 75 lots (limite de la formule Pro : 50).")
 const checkout=await changeSubscriptionPlan("A","PRO","monthly")
 expect(checkout.success).toBe(false)
 expect(checkout.error).toContain("75 lots")
 expect(createCheckoutSession).not.toHaveBeenCalled()
})
it("A534 : paiement régularisé chez Stripe avant synchronisation — la baisse vers Starter hors plafond est refusée", async () => {
 const subs=[{...active("A","ENTERPRISE"),status:"PAST_DUE"}]
 install(subs,[25])
 const remote=(p:string)=>({id:"sub_A",status:"active",items:{data:[{id:"si",price:{id:p},current_period_end:end.getTime()/1000}]}})
 retrieveStripe.mockResolvedValue(remote("price_ent_m"))
 const preview=await previewPlanChange("A","STARTER")
 expect(preview.data?.blocked).toBe(true)
 const result=await changeSubscriptionPlan("A","STARTER","monthly")
 expect(result.success).toBe(false)
 expect(result.error).toContain("25 lots")
 expect(updateStripe).not.toHaveBeenCalled()
})
})

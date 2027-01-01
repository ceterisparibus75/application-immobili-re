import { expect, it } from "vitest";
import { operationalReview, reviewVersion, type ReviewQuestion } from "./workflow-review-live";

const first = "2026-03-29T00:50:00.000Z";
const start = "2026-03-29T01:05:00.000Z";
const now = new Date("2026-03-29T02:00:00.000Z");
const before = new Date("2026-03-29T01:10:00.000Z");
const scenarios = [
  "courriel", "appel", "silence", "relance", "étape 2", "suite ignorée",
  "société étrangère", "ancien format", "sans résultat", "sans plan",
  "doublon plan", "doublon résultat", "autre étape", "étape vide", "canal inconnu",
  "exécution terminée", "en cours", "clôture absente", "date impossible", "début futur",
  "heure inversée", "débuts identiques", "succès après incertitude", "autre question", "contexte vide",
];
const cases = ["Atlas","Boréal"].flatMap(society => ["Alice","Bob"].flatMap(user =>
  scenarios.map((scenario,index) => ({society,user,scenario,index}))));

it.each(cases)("$society · $user · $scenario", ({society,user,index}) => {
  const step = {id:"x",type:index===1?"webhook":"send_email",config:{body:"privé"}};
  const result = {stepId:"x",status:"uncertain",startedAt:start,error:"privé"};
  const journal = {version:2, firstStartedAt:first, attempts:1, plan:[step],results:[result],
    context:{societyId:society,entityId:"privé",entityData:{version:"privé"}}};
  const run = {id:"privé",createdAt:new Date(first),completedAt:before as Date|null,status:"FAILED",stepResults:journal};
  let question: ReviewQuestion = "review";
  const runs = [run];
  switch(index) {
    case 2: question="silence"; break;
    case 3: question="retry"; break;
    case 4:
      journal.plan.unshift({...step,id:"prev"});
      journal.results.unshift({...result,stepId:"prev",status:"success"}); break;
    case 5: case 22:
      journal.plan.push({...step,id:"after"});
      journal.results.push({...result,stepId:"after",status:index===5?"skipped":"success"}); break;
    case 6: journal.context.societyId="étrangère"; break;
    case 7: journal.version=1; break;
    case 8: journal.results=[]; break;
    case 9: journal.plan=[]; break;
    case 10: journal.plan.push(step); break;
    case 11: journal.results.push(result); break;
    case 12: result.stepId="autre"; break;
    case 13: step.id=result.stepId=" "; break;
    case 14: step.type="send_notification"; break;
    case 15: run.status="COMPLETED"; break;
    case 16: run.status="RUNNING"; break;
    case 17: run.completedAt=null; break;
    case 18: result.startedAt="2026-02-31T01:00:00.000Z"; break;
    case 19: result.startedAt="2027-01-01T00:00:00.000Z"; break;
    case 20: journal.firstStartedAt=before.toISOString(); break;
    case 21: runs.push({...run,id:"other"}); break;
    case 23: question="other" as ReviewQuestion; break;
    case 24: journal.context.societyId=""; break;
  }
  expect(reviewVersion(user,society,"wf",before,run)).not.toBe(reviewVersion(user==="Bob"?"Alice":"Bob",society,"wf",before,run));
  const answer=operationalReview(society,society,runs,question,now);
  if(index>=6) return expect(answer).toBeNull();
  expect(answer).toMatchObject({society,source:"Journal d’exécution · format v2",position:index===4?2:1,
    channel:index===1?"Appel externe":"Courriel",started:"29/03/2026 03:05"});
  expect(answer?.version).toContain("non établie");
  expect(JSON.stringify(answer)).not.toContain("privé");
  expect(answer?.answer).toContain(index===2?"ni remise ni échec":index===3?"doublon":"manque");
});

import {prisma} from "./prisma";
import {getParisDateParts} from "./paris-date";
import {annualTarget,reminderStage} from "./charge-assistant";
import {notifyRecipientsOnce} from "./notifications-internal";
import {REGULARIZATION_LEASE_STATUSES,leaseOccupancyInPeriod} from "@/actions/charge-shared";

export async function annualReminders(now:Date) {
  const prior=getParisDateParts(now).year-1;
  let cursor:string|undefined, created=0;
  for(;;){
    const leases=await prisma.lease.findMany({
      where:{deletedAt:null,society:{isDemo:false},status:{in:[...REGULARIZATION_LEASE_STATUSES]},
        ...(cursor?{id:{gt:cursor}}:{}),OR:[{startDate:{lt:new Date(prior+1,0,1)}},{chargeYearReviews:{some:{}}}]},
      select:{id:true,societyId:true,startDate:true,status:true,entryDate:true,endDate:true,exitDate:true,
        lot:{select:{building:{select:{id:true,societyId:true}}}},
        chargeYearReviews:{select:{status:true,payment:true,fiscalYear:true,targetDay:true}},
        chargeRegularizations:{where:{isFinalized:true},select:{fiscalYear:true}}},
      take:250,orderBy:{id:"asc"}
    });
    const groups=new Map<string,{societyId:string;year:number;stage:string;target:string;building:string}>();
    for(const l of leases??[]){
      if(l.lot.building.societyId!==l.societyId)continue;
      for(const year of new Set([prior,...l.chargeYearReviews.map(r=>r.fiscalYear)])){
        const review=l.chargeYearReviews.find(r=>r.fiscalYear===year);
        if(l.chargeRegularizations.some(r=>r.fiscalYear===year) || (review?.status==="EXTERNAL" && review.payment!=="GAP"))continue;
        const target=annualTarget(year,review?.targetDay);
        const stage=reminderStage(target,now);
        if(!stage || !leaseOccupancyInPeriod(l,new Date(year,0,1),new Date(year,11,31)))continue;
        const building=l.lot.building.id;
        groups.set([building,year,target].join("/"),{societyId:l.societyId,building,year,target,stage});
      }
    }
    for(const {societyId,building,year,target,stage} of groups.values()){
      const users=await prisma.userSociety.findMany({where:{societyId,role:{in:["ADMIN_SOCIETE","SUPER_ADMIN","GESTIONNAIRE","COMPTABLE"]}},select:{userId:true}});
      const society=await prisma.society.findUnique({where:{id:societyId},select:{ownerId:true,proprietaire:{select:{userId:true}}}});
      const userIds=[...users.map(u=>u.userId),society?.ownerId,society?.proprietaire?.userId].filter((id):id is string=>!!id);
      created+=await notifyRecipientsOnce({userIds,societyId,type:"BAIL_EXPIRING",
        title:"Régularisations "+year+" · "+stage,
        message:"Contrôle à terminer avant la date de suivi du "+target.split("-").reverse().join("/")+". Vérifiez les pièces et les écarts dans le suivi annuel.",
        link:"/charges/suivi-annuel?year="+year+"&buildingId="+building+"&rappel="+target+"-"+encodeURIComponent(stage),
        since:new Date(year,0,1)});
    }
    if(!leases || leases.length<250)break;
    cursor=leases[leases.length-1]!.id;
  }
  return created;
}

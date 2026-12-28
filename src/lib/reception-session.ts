import {prisma} from "./prisma";
import {getFullSession} from "./auth-session";
import {getOptionalAccessibleActiveSocietyId} from "./active-society";
import type {Context,ReadSql} from "./reception-file";
// En production le journal isolé ne permet que la lecture.
export function consultationSeule(){
  return process.env.NODE_ENV==="production" || process.env.MG_INBOX_RESTRICTED==="1";
}
export async function receptionSession<T>(run:(q:ReadSql,c:Context)=>Promise<T>){
  if(process.env.MG_SHARED_RECEIPTS!=="1")return null;
  const user=(await getFullSession())?.user?.id;
  if(!user)return null;
  const active=await getOptionalAccessibleActiveSocietyId(user,{module:"banque",permission:"read",minRole:"ADMIN_SOCIETE"});
  if(!active)return null;
  return prisma.$transaction(async tx=>{
    if(consultationSeule()){
      await tx.$executeRaw`SET LOCAL ROLE mg_inbox_view`;
      await tx.$queryRaw`SELECT set_config('mg.inbox_owner',${user},true)`;
    }
    return run(<R>(sql:TemplateStringsArray,...values:string[])=>tx.$queryRaw<R[]>(sql,...values),{user,active});
  });
}

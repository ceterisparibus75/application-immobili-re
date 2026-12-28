import {prisma} from "./prisma";
import {getFullSession} from "./auth-session";
import {getOptionalAccessibleActiveSocietyId} from "./active-society";
import type {Context,ReadSql} from "./reception-file";
export async function receptionSession<T>(run:(q:ReadSql,c:Context)=>Promise<T>){
  if(process.env.MG_SHARED_RECEIPTS!=="1")return null;
  const user=(await getFullSession())?.user?.id;
  if(!user)return null;
  const active=await getOptionalAccessibleActiveSocietyId(user,{module:"banque",permission:"read",minRole:"ADMIN_SOCIETE"});
  if(!active)return null;
  return prisma.$transaction(async tx=>run(<R>(sql:TemplateStringsArray,...values:string[])=>tx.$queryRaw<R[]>(sql,...values),{user,active}));
}

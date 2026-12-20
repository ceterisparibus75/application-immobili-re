// Agent autonome, installé dans un dossier privé hors Drive. Aucun secret en argument.
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, renameSync, writeFileSync, copyFileSync, unlinkSync, statSync, constants } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, basename } from "node:path";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

process.umask(0o077);
const root = fileURLToPath(new URL(".", import.meta.url));
const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
const read = p => readFileSync(p, "utf8").trim();
const target = config.directory;
const state = join(root, "last.json");
const log = (msg) => console.log(new Date().toISOString(), msg);
const env = { PATH: "/opt/homebrew/bin:/usr/bin:/bin", HOME: homedir() };
const run = (bin,args,extra={},timeout=15000) => {
  const result = spawnSync(bin,args,{encoding:"utf8",env:{...env,...extra},timeout});
  if (result.status !== 0) throw new Error("commande");
  return result.stdout.trim();
};
const settings = {};
for (const name of [".env",".env.local"]) {
  const path = join(config.project,name);
  if (existsSync(path)) Object.assign(settings,parseEnv(read(path)));
}
async function alert(message) {
  log(message);
  try { run("/usr/bin/osascript",["-e",'display notification '+JSON.stringify(message)+' with title "MyGestia · Sauvegarde"']); }
  catch { log("Notification Mac indisponible"); }
  try {
    const response = await fetch("https://api.resend.com/emails",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(20000),
      headers:{Authorization:"Bearer "+settings.RESEND_API_KEY,"Content-Type":"application/json"},
      body:JSON.stringify({from:settings.EMAIL_FROM,to:[config.to],subject:"MyGestia · "+message,
        text:message+"\nContrôle du "+new Date().toISOString()+"\nConsulter le journal local MyGestia-PRA sur le Mac."})
    });
    if(!response.ok) throw new Error("refus");
    log("Courriel accepté par Resend");
    return true;
  } catch { log("Envoi du courriel impossible"); return false; }
}
async function digest(path) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest("hex");
}
function check(ok) { if (!ok) throw new Error("contrôle"); }
async function execute() {
  check(statSync(target).isDirectory());
  run("/usr/bin/pgrep",["-x","Google Drive"]);
  const previous = existsSync(state) ? JSON.parse(read(state)) : null;
  let age = Infinity;
  if (previous) {
    const path = join(target,previous.name);
    age = Date.now()-previous.started;
    check(age>=0);
    if (!existsSync(path) || await digest(path)!==previous.hash) {
      await alert("Archive absente ou altérée dans le dossier Drive");
      age=Infinity;
    }
  }
  if(age<12*3600000) { log("Copie récente vérifiée localement"); return; }
  if(previous && age>=18*3600000 && Number.isFinite(age)) await alert("Aucune copie récente depuis au moins 18 h");
  const started=Date.now();
  const projectUrl=settings.NEXT_PUBLIC_SUPABASE_URL;
  check(projectUrl===config.url && settings.SUPABASE_SERVICE_ROLE_KEY);
  const name=process.argv[2]==="--initial" ? basename(process.argv[3]) :
    run("/usr/bin/python3",["-B",join(root,"pra.py"),"backup",root],{
      NEXT_PUBLIC_SUPABASE_URL:projectUrl,SUPABASE_SERVICE_ROLE_KEY:settings.SUPABASE_SERVICE_ROLE_KEY,
      SUPABASE_STORAGE_BUCKET:settings.SUPABASE_STORAGE_BUCKET||"documents",
      PRA_AGE_RECIPIENT:read(join(root,"recipient"))
    }, 3*3600000);
  check(/^\d{8}T\d{6}Z-[0-9a-f]{32}\.zip\.age$/.test(name));
  const file=join(root,name),dest=join(target,name);
  const hash=await digest(file);
  check(statSync(file).size>200 && !existsSync(dest));
  copyFileSync(file,dest+".part",constants.COPYFILE_EXCL);
  check(await digest(dest+".part")===hash);
  renameSync(dest+".part",dest);
  writeFileSync(state+".tmp",JSON.stringify({started,name,hash}));
  renameSync(state+".tmp",state);
  unlinkSync(file);
  log("Archive chiffrée vérifiée dans le dossier Drive");
}
try {
  if(process.argv[2]==="--test-alert") {
    if(!await alert("Test des alertes de sauvegarde, aucune intervention requise")) process.exitCode=1;
  } else await execute();
} catch {
  await alert("Échec du contrôle ou de la sauvegarde, nouvelle tentative au prochain passage");
  process.exitCode=1;
}

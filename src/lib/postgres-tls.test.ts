// @vitest-environment node
import { afterAll, beforeAll, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, createServer, type Server } from "node:tls";
import { postgresOptions } from "./postgres-tls.mjs";

const hostname = "aws-1-eu-west-1.pooler.supabase.com";
const endpoint = "postgresql://test:p%40ss@" + hostname + ":6543/postgres?sslmode=verify-full";
const settings = postgresOptions(endpoint);
const ca = readFileSync("ops/transfers/mg-supa-ca.crt", "utf8").trim();
const dir = mkdtempSync(join(tmpdir(), "tls-pg-test-"));
let server: Server;
let port: number;
let fixtureCA: string;

beforeAll(async () => {
  execFileSync("openssl", ["req","-x509","-newkey","rsa:2048","-nodes","-days","1",
    "-subj","/CN="+hostname,"-addext","subjectAltName=DNS:"+hostname,
    "-keyout","key.pem","-out","leaf.pem"], {cwd:dir,stdio:"ignore"});
  fixtureCA = readFileSync(join(dir,"leaf.pem"),"utf8");
  server = createServer({cert:fixtureCA,key:readFileSync(join(dir,"key.pem"))}, socket => socket.end());
  await new Promise<void>((resolve,reject) => {
    server.once("error",reject);
    server.listen(0,"127.0.0.1",resolve);
  });
  const a = server.address();
  if (!a || typeof a==="string") throw Error("Port de test absent");
  port = a.port;
});
afterAll(() => {
  server?.close();
  rmSync(dir,{recursive:true,force:true});
});

function handshake(authority: string, name=hostname) {
  return new Promise<boolean>((resolve,reject) => {
    const socket=connect({...settings.ssl,host:"127.0.0.1",port,ca:authority,servername:name},()=>{
      resolve(socket.authorized);
      socket.end();
    });
    socket.once("error",reject);
  });
}
it("conserve la CA intégrée et le nom sans exposer de connectionString à pg",()=>{
  expect(settings).toMatchObject({host:hostname,port:6543,user:"test",password:"p@ss",database:"postgres",
    ssl:{ca,rejectUnauthorized:true,servername:hostname}});
  expect(settings).not.toHaveProperty("connectionString");
  expect(postgresOptions(endpoint.replace("6543","5432")).ssl).toEqual(settings.ssl);
});
it("accepte le certificat connu pour son nom",async()=>expect(await handshake(fixtureCA)).toBe(true));
it("refuse une autorité inconnue",async()=>{
  await expect(handshake(ca)).rejects.toMatchObject({code:"DEPTH_ZERO_SELF_SIGNED_CERT"});
});
it("refuse un mauvais nom même avec la bonne autorité",async()=>{
  await expect(handshake(fixtureCA,"autre.invalid")).rejects.toMatchObject({code:"ERR_TLS_CERT_ALTNAME_INVALID"});
});
it.each(["sslmode=disable","sslmode=no-verify","host=autre.invalid","sslrootcert=x","options=x"])("refuse la surcharge %s", option=>{
  expect(()=>postgresOptions(endpoint+"&"+option)).toThrow();
});

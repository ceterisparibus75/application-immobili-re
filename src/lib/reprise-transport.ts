import { AsyncLocalStorage } from "node:async_hooks";
import * as tls from "node:tls";
import { previewRead } from "./reprise-preview";
import { Socket } from "node:net";

// En recette privée, le seul service TCP sortant autorisé à l'application
// est le pool PostgreSQL. Les téléchargements Storage passent par fetch.
export function restrictPreviewTransport() {
  const roots = Buffer.from(process.env.MG92_POOL_CA ?? "", "base64").toString("ascii")
    .match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
  if (!roots?.length) throw Error("Certificat de recette absent");
  const runtime = tls as typeof tls & {
    getCACertificates(kind: "default"): string[];
    setDefaultCACertificates(certs: string[]): void;
  };
  runtime.setDefaultCACertificates([...runtime.getCACertificates("default"), ...roots]);
  const storageRead = new AsyncLocalStorage<boolean>();
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    if (!previewRead(req.method, new URL(req.url))) throw Error("Sortie de recette refusée");
    return storageRead.run(true, () => original(req, { redirect: "error" }));
  };
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = new Proxy(connect, {
    apply(fn, socket, args) {
      const first = Array.isArray(args[0]) ? args[0][0] : args[0];
      const host = typeof first === "object" ? first?.host : args[1];
      const port = Number(typeof first === "object" ? first?.port : first);
      if (storageRead.getStore() === true && port === 443 && host === "ffuhhujwysopwtynddgw.supabase.co") {
        return Reflect.apply(fn, socket, args);
      }
      if (host !== "aws-1-eu-west-1.pooler.supabase.com" || ![5432,6543].includes(port)) {
        throw Error("Transport de recette refusé");
      }
      return Reflect.apply(fn, socket, args);
    }
  });
}

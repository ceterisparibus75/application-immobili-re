import { Worker } from "node:worker_threads";
import path from "node:path";
import { createHash } from "node:crypto";
import { mask, type Mask } from "./dataroom-vision";

export const digestOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export type PagePixels = { jpeg: Uint8Array; total: number };
export async function renderPage(
  bytes: Uint8Array,
  mime: string | null,
  page: number,
  masks: Mask[],
  label: string,
) {
  if (
    bytes.length > 15000000 ||
    !Number.isInteger(page) ||
    page < 1 ||
    page > 1000 ||
    !mask.array().max(300).safeParse(masks).success
  )
    throw Error("Page invalide");
  const worker: Worker = Reflect.construct(Worker, [
    path.join(/* turbopackIgnore: true */ process.cwd(), "src/lib/dataroom-page-worker.mjs"),
    {
      workerData: { bytes, mime, page, masks, label: label.replace(/\s+/g, " ").slice(0, 440) },
      resourceLimits: { maxOldGenerationSizeMb: 384 },
      stdout: true,
      stderr: true,
    },
  ]);
  try {
    return await new Promise<PagePixels>((resolve, reject) => {
      const fail = () => reject(Error("Page inaccessible"));
      const timer = setTimeout(fail, 15000);
      worker.once("message", (p: PagePixels | null) => {
        clearTimeout(timer);
        if (!p?.jpeg.length || !p.total) return fail();
        resolve(p);
      });
      worker.once("error", () => {
        clearTimeout(timer);
        fail();
      });
      worker.once("exit", () => {
        clearTimeout(timer);
        fail();
      });
    });
  } finally {
    await worker.terminate();
  }
}

// Exercice local sans identifiants. Aucun fichier persistant ni connexion externe.
import { createServer, request } from "node:http";
import { once } from "node:events";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
const tiers = process.argv.slice(2).map(Number);
if (!tiers.length || !tiers.every((n) => [2, 10, 25].includes(n)))
  throw Error("Préciser les paliers en Go : 2 10 25");
const chunk = Buffer.alloc(6 * 1024 * 1024, 65);
for (const gb of tiers) {
  let total = 0,
    offset = 0,
    parts = 0,
    peak = 0,
    files = 0;
  let received, expected;
  const server = createServer(async (req, res) => {
    if (req.method !== "PATCH" || req.url !== "/fixture" || Number(req.headers["upload-offset"]) !== offset) {
      res.writeHead(409).end();
      return;
    }
    for await (const data of req) {
      received.update(data);
      offset += data.length;
      total += data.length;
    }
    res.writeHead(204, { "Upload-Offset": String(offset) }).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const started = performance.now();
  async function send(data, start) {
    const req = request({
      host: "127.0.0.1",
      port: server.address().port,
      path: "/fixture",
      method: "PATCH",
      headers: { "Upload-Offset": start, "Content-Length": data.length },
    });
    const promise = once(req, "response");
    req.end(data);
    const [res] = await promise;
    res.resume();
    await once(res, "end");
    return res;
  }
  try {
    while (total < gb * 1e9) {
      const size = Math.min(2e9, gb * 1e9 - total);
      offset = 0;
      received = createHash("sha256");
      expected = createHash("sha256");
      while (offset < size) {
        const data = chunk.subarray(0, Math.min(chunk.length, size - offset));
        data.writeUInt32BE(parts++);
        expected.update(data);
        const start = offset;
        const result = await send(data, start);
        assert.equal(result.statusCode, 204);
        assert.equal(Number(result.headers["upload-offset"]), start + data.length);
        if (start === 0) assert.equal((await send(Buffer.alloc(0), start)).statusCode, 409);
        peak = Math.max(peak, process.memoryUsage.rss());
      }
      assert.equal(received.digest("hex"), expected.digest("hex"));
      files++;
    }
    assert.equal(total, gb * 1e9);
    const ms = performance.now() - started;
    console.log(
      JSON.stringify({
        mode: "loopback",
        gb,
        files,
        parts,
        total,
        ms: Math.round(ms),
        MBps: Math.round(total / ms / 1000),
        peakMB: Math.ceil(peak / 1e6),
        integrity: true,
      }),
    );
  } finally {
    server.close();
  }
}

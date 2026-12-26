const { archive, folder } = require("./ventes.cjs");
const fs = require("node:fs"),
  assert = require("node:assert/strict"),
  path = require("node:path");
const root = fs.mkdtempSync(
  path.join(require("node:os").tmpdir(), "registre-"),
);
const cfg = { root: fs.realpathSync(root), pilot: "Test", months: {} };
fs.mkdirSync(path.join(root, "Test/Comptabilité/2027/Produits/2027-01"), {
  recursive: true,
});
const dir = folder(cfg, { periodStart: "2027-01-01" });
const bytes = Buffer.from("%PDF-test");
const first = archive(dir, "F-1", bytes);
assert(first[1]);
assert(!archive(dir, "F-1", bytes)[1]);
assert.throws(() => archive(dir, "F-1", bytes, "incorrect"));
assert.throws(() => archive(dir, "../F-1", bytes));
assert(archive(dir, "F-1", Buffer.from("%PDF-test2"))[1]);
assert.deepEqual(fs.readFileSync(first[0]), bytes);

// @vitest-environment node
import {it,expect} from "vitest";
import JSZip from "jszip";
import {readFile} from "node:fs/promises";

it("livre une extension identique aux sources et limitée à la sélection utilisateur",async()=>{
  const zip=await JSZip.loadAsync(await readFile("public/mygestia-syndics.zip"));
  const names=["manifest.json","popup.html","popup.js","bridge.js","worker.js"];
  expect(Object.keys(zip.files).sort()).toEqual(names.sort());
  for(const name of names)expect(await zip.file(name)?.async("string")).toEqual(await readFile("extension/syndics/"+name,"utf8"));
  const manifest=JSON.parse(await zip.file("manifest.json")!.async("string"));
  expect(manifest.permissions).toEqual(["activeTab","scripting","storage"]);
  expect(manifest.content_scripts[0].matches).toEqual(["https://app.mygestia.immo/*"]);
});

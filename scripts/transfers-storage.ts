import { createClient } from "@supabase/supabase-js";
import { ALLOWED_DOCUMENT_MIME_TYPES } from "../src/lib/document-upload-security";

async function provision() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const name = "mygestia-transfers";
  if (
    !url ||
    !key ||
    !process.argv[2] ||
    url !== "https://" + process.argv[2] + ".supabase.co" ||
    process.env.SUPABASE_STORAGE_BUCKET === name
  )
    throw Error("Projet ou stockage incompatible");
  const { storage } = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: list, error } = await storage.listBuckets();
  if (error || !list) throw Error("Lecture des espaces impossible");
  const allowedMimeTypes = [...ALLOWED_DOCUMENT_MIME_TYPES];
  const fileSizeLimit = process.argv[3] === "--inherit-project-limit" ? undefined : 2_000_000_000;
  if (!list.some((b) => b.id === name)) {
    const result = await storage.createBucket(name, { public: false, fileSizeLimit, allowedMimeTypes });
    if (result.error) throw Error("Création refusée " + result.error.message.slice(0, 120));
  }
  const { data } = await storage.getBucket(name);
  if (
    !data ||
    data.public !== false ||
    (fileSizeLimit === undefined ? data.file_size_limit != null : Number(data.file_size_limit) !== fileSizeLimit) ||
    data.allowed_mime_types?.length !== allowedMimeTypes.length ||
    !allowedMimeTypes.every((m) => data.allowed_mime_types?.includes(m))
  )
    throw Error("Paramètres du stockage à vérifier");
  process.stdout.write(
    fileSizeLimit
      ? "Stockage privé confirmé, 2 Go par objet, 6 formats.\n"
      : "Stockage privé confirmé, plafond du projet, 6 formats.\n",
  );
}
provision().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});

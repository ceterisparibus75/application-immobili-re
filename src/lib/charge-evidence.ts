import { isSafeStoragePath } from "./storage-paths";

export function chargeEvidenceHref(url: string, societyId: string) {
  if (/^\/documents\?documentId=[a-z0-9_-]+$/i.test(url) || /^https?:\/\//i.test(url)) return url;
  if (url.startsWith("documents/" + societyId + "/") && isSafeStoragePath(url)) {
    return "/api/storage/view?path=" + encodeURIComponent(url);
  }
  return null;
}

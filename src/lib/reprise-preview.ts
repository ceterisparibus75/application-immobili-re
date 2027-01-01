// Ce filtre ne remplace ni les contrôles métier ni le filtrage SQL.
export function preview92() {
  return process.env.VERCEL_ENV === "preview" && process.env.MG92_PRIVATE === "1";
}

export function previewRoute(method: string, path: string) {
  if (path === "/api/society/bootstrap") return method === "GET";
  const auth = /^\/(login(\/two-factor)?|api\/auth\/(csrf|providers|session|signin|signout|callback\/credentials|error))\/?$/.test(path);
  if (method === "POST") return auth;
  if (method !== "GET" && method !== "HEAD") return false;
  return auth || path === "/" || /^\/(documents|proprietaire|compte|dashboard|societes|parametres|locataires|patrimoine|facturation|baux|banque|notifications|settings\/security)(\/[a-zA-Z0-9_-]+)*\/?$/.test(path) || path === "/api/storage/view";
}

export function previewRead(method: string, url: URL) {
  return (method === "GET" || method === "HEAD") &&
    url.origin === "https://ffuhhujwysopwtynddgw.supabase.co" &&
    url.pathname.startsWith("/storage/v1/object/") && !url.username && !url.password;
}

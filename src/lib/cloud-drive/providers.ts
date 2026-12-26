import { createHash, randomBytes } from "node:crypto";
export const providers = {
  google: {
    name: "Google Drive",
    auth: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scope: "https://www.googleapis.com/auth/drive",
  },
  microsoft: {
    name: "OneDrive",
    auth: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scope: "offline_access https://graph.microsoft.com/Files.ReadWrite",
  },
  dropbox: {
    name: "Dropbox",
    auth: "https://www.dropbox.com/oauth2/authorize",
    token: "https://api.dropboxapi.com/oauth2/token",
    scope: "files.metadata.read files.content.write files.content.read",
  },
} as const;
export type Provider = keyof typeof providers;
export const supported = (p: string): p is Provider =>
  Object.hasOwn(providers, p);
export const hash = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
export const nonce = () => randomBytes(32).toString("base64url");
export function config(p: Provider) {
  const prefix = "CLOUD_" + p.toUpperCase() + "_";
  const id = process.env[prefix + "ID"],
    secret = process.env[prefix + "SECRET"],
    origin = process.env.CLOUD_DRIVE_ORIGIN;
  if (!id || !secret || !origin || !/^https:\/\/[a-z0-9.-]+$/.test(origin))
    return null;
  return { id, secret, origin, redirect: origin + "/api/cloud-drive/" + p };
}
export function authorization(p: Provider, state: string, verifier: string) {
  const c = config(p);
  if (!c) throw Error();
  const url = new URL(providers[p].auth);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: c.id,
    redirect_uri: c.redirect,
    scope: providers[p].scope,
    state,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  }).toString();
  if (p === "google") {
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent select_account");
  }
  if (p === "dropbox") url.searchParams.set("token_access_type", "offline");
  if (p === "microsoft") url.searchParams.set("prompt", "select_account");
  return url.toString();
}
async function request(url: string, init: RequestInit) {
  return fetch(url, {
    ...init,
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
}
export async function exchange(
  p: Provider,
  grant: { code: string; verifier: string } | { refresh: string },
) {
  const c = config(p);
  if (!c) throw Error();
  const body = new URLSearchParams({
    client_id: c.id,
    client_secret: c.secret,
  });
  if ("code" in grant) {
    body.set("grant_type", "authorization_code");
    body.set("code", grant.code);
    body.set("code_verifier", grant.verifier);
    body.set("redirect_uri", c.redirect);
  } else {
    body.set("grant_type", "refresh_token");
    body.set("refresh_token", grant.refresh);
  }
  const r = await request(providers[p].token, { method: "POST", body });
  if (!r.ok) throw Error();
  const data = await r.json();
  const refresh =
    data.refresh_token || ("refresh" in grant ? grant.refresh : null);
  if (
    typeof refresh !== "string" ||
    !refresh ||
    typeof data.access_token !== "string" ||
    !data.access_token
  )
    throw Error();
  return { access: data.access_token as string, refresh };
}
const google = "https://www.googleapis.com/drive/v3/files";
const graph = "https://graph.microsoft.com/v1.0/me/drive";
const dbx = "https://api.dropboxapi.com/2/files/";
function id(value: unknown) {
  if (typeof value !== "string" || !/^[-a-zA-Z0-9_!]+$/.test(value))
    throw Error();
  return value;
}
async function read(r: Response) {
  if (!r.ok) throw Error();
  return r.json();
}
export type AccessStamp = { digest: string; readers: number; editors: number };
export class AccessChanged extends Error {}
type GoogleEntry = {
  type?: string;
  role?: string;
  id?: string;
  deleted?: boolean;
  pendingOwner?: boolean;
  expirationTime?: string;
};
export function namedAccess(entries?: GoogleEntry[]): AccessStamp {
  if (
    !Array.isArray(entries) ||
    entries.filter((e) => e.role === "owner").length !== 1
  )
    throw new AccessChanged();
  const members = new Map<string, string>();
  for (const e of entries) {
    if (
      e.type !== "user" ||
      !e.id ||
      !e.role ||
      !["owner", "writer", "reader", "commenter"].includes(e.role) ||
      e.pendingOwner ||
      e.expirationTime ||
      e.deleted ||
      members.has(e.id)
    )
      throw new AccessChanged();
    members.set(e.id, e.role);
  }
  const editors = entries.filter((e) => e.role === "writer").length;
  return {
    digest: hash(
      JSON.stringify(
        [...members].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ),
    ),
    editors,
    readers: entries.length - editors - 1,
  };
}
export async function googleAccess(
  access: string,
  fileId: string,
  expected?: AccessStamp,
  parent?: string,
  folder = true,
  expectedName?: string,
) {
  const fields =
    "id,name,mimeType,parents,trashed,ownedByMe,permissions(id,type,role,deleted,pendingOwner,expirationTime)";
  const file = await read(
    await request(
      google + "/" + id(fileId) + "?fields=" + encodeURIComponent(fields),
      { headers: { Authorization: "Bearer " + access } },
    ),
  );
  if (
    file.id !== fileId ||
    (expectedName !== undefined && file.name !== expectedName) ||
    file.trashed !== false ||
    file.ownedByMe !== true ||
    file.mimeType !==
      (folder ? "application/vnd.google-apps.folder" : "application/pdf") ||
    (parent &&
      (!Array.isArray(file.parents) ||
        file.parents.length !== 1 ||
        file.parents[0] !== parent))
  )
    throw new AccessChanged();
  const stamp = namedAccess(file.permissions);
  if (expected && expected.digest !== stamp.digest) throw new AccessChanged();
  return stamp;
}
// Compare the provider's actual bytes before acknowledging a retry.
export async function upload(
  p: Provider,
  access: string,
  root: string,
  folders: string[],
  file: string,
  bytes: Buffer,
  expected?: AccessStamp,
  onExisting?: () => void,
) {
  if (
    ![...folders, file].every((s) =>
      /^[A-Za-z0-9_-][A-Za-z0-9_ -]{0,135}$/.test(s),
    )
  )
    throw Error();
  const name = file + ".pdf";
  const call = (url: string, init: RequestInit = {}) =>
    request(url, {
      ...init,
      headers: { Authorization: "Bearer " + access, ...init.headers },
    });
  const post = (url: string, obj: unknown) =>
    call(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(obj),
    });
  if (p === "google") {
    if (!expected) throw new AccessChanged();
    let parent = id(root);
    await googleAccess(access, parent, expected);
    for (const part of [...folders, name]) {
      const q = new URLSearchParams({
        q:
          "trashed = false and '" +
          parent +
          "' in parents and name = '" +
          part +
          "'",
        fields: "nextPageToken,files(id,mimeType,sha256Checksum,shared)",
        pageSize: "2",
      });
      const listing = await read(await call(google + "?" + q));
      if (listing.nextPageToken || listing.files.length > 1) throw Error();
      const existing = listing.files[0];

      if (part !== name) {
        const mimeType = "application/vnd.google-apps.folder";
        if (existing && existing.mimeType !== mimeType) throw Error();
        const child = id(
          existing?.id ??
            (
              await read(
                await post(google, { name: part, mimeType, parents: [parent] }),
              )
            ).id,
        );
        await googleAccess(access, child, expected, parent);
        parent = child;
      } else {
        let result = existing;
        if (!result) {
          const boundary = nonce();
          const body = Buffer.concat([
            Buffer.from(
              "--" +
                boundary +
                "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
                JSON.stringify({ name, parents: [parent] }) +
                "\r\n--" +
                boundary +
                "\r\nContent-Type: application/pdf\r\n\r\n",
            ),
            bytes,
            Buffer.from("\r\n--" + boundary + "--\r\n"),
          ]);
          result = await read(
            await call(
              "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,sha256Checksum",
              {
                method: "POST",
                headers: {
                  "Content-Type": "multipart/related; boundary=" + boundary,
                },
                body: new Uint8Array(body),
              },
            ),
          );
        }
        if (result.sha256Checksum !== hash(bytes)) throw Error();
        await googleAccess(access, id(result.id), expected, parent, false);
        if (existing) onExisting?.();
        return id(result.id);
      }
    }
  }
  if (p === "microsoft") {
    let parent = id(root);
    for (const part of folders) {
      const base = graph + "/items/" + parent;
      const found = await call(base + ":/" + encodeURIComponent(part));
      const dir = await read(
        found.status === 404
          ? await post(base + "/children", {
              name: part,
              folder: {},
              "@microsoft.graph.conflictBehavior": "fail",
            })
          : found,
      );
      if (!dir.folder || dir.remoteItem || dir.shared) throw Error();
      parent = id(dir.id);
    }
    const target = graph + "/items/" + parent + ":/" + encodeURIComponent(name);
    const found = await call(target);
    const result = await read(
      found.status === 404
        ? await call(
            target + ":/content?@microsoft.graph.conflictBehavior=fail",
            {
              method: "PUT",
              headers: {
                "Content-Type": "application/pdf",
                "If-None-Match": "*",
              },
              body: new Uint8Array(bytes),
            },
          )
        : found,
    );
    if (
      result.remoteItem ||
      result.shared ||
      !result.file ||
      result.size !== bytes.length
    )
      throw Error();
    const item = await read(await call(graph + "/items/" + id(result.id)));
    if (item.size !== bytes.length || item.shared || item.remoteItem)
      throw Error();
    const download = new URL(item["@microsoft.graph.downloadUrl"]);
    if (
      download.protocol !== "https:" ||
      download.port ||
      download.username ||
      download.password ||
      ![
        ".sharepoint.com",
        ".1drv.com",
        ".onedrive.com",
        ".files.live.com",
      ].some((s) => download.hostname.endsWith(s))
    )
      throw Error();
    const copy = await request(download.toString(), {});
    if (
      !copy.ok ||
      Number(copy.headers.get("content-length")) !== bytes.length ||
      hash(Buffer.from(await copy.arrayBuffer())) !== hash(bytes)
    )
      throw Error();
    return id(result.id);
  }
  if (p === "dropbox") {
    let path = root;
    for (const part of folders) {
      path += "/" + part;
      const folder = await post(dbx + "create_folder_v2", {
        path,
        autorename: false,
      });
      if (!folder.ok) {
        if (folder.status !== 409) throw Error();
        const meta = await read(await post(dbx + "get_metadata", { path }));
        if (meta[".tag"] !== "folder" || meta.sharing_info) throw Error();
      }
    }
    path += "/" + name;
    const r = await call("https://content.dropboxapi.com/2/files/upload", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "Dropbox-API-Arg": ascii({
          path,
          mode: "add",
          autorename: false,
          strict_conflict: true,
        }),
      },
      body: new Uint8Array(bytes),
    });
    const meta = await read(
      r.status === 409 ? await post(dbx + "get_metadata", { path }) : r,
    );
    const h = createHash("sha256");
    for (let i = 0; i < bytes.length; i += 4194304)
      h.update(
        createHash("sha256")
          .update(bytes.subarray(i, i + 4194304))
          .digest(),
      );
    if (meta.sharing_info || !meta.id || meta.content_hash !== h.digest("hex"))
      throw Error();
    return String(meta.id);
  }
  throw Error();
}
function ascii(v: unknown) {
  return JSON.stringify(v).replace(
    /[^\x20-\x7e]/g,
    (s) => "\\u" + s.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}
export type Remote = {
  checksum?: string;
  id: string;
  name: string;
  dir: boolean;
  size: number;
  rev: string;
};
export type Page = { items: Remote[]; next?: string };
export async function list(
  p: Provider,
  access: string,
  folder: string,
  cursor?: string,
): Promise<Page> {
  const headers = { Authorization: "Bearer " + access };
  if (p === "google") {
    const query = new URLSearchParams({
      q: "trashed = false and '" + id(folder || "root") + "' in parents",
      fields:
        "nextPageToken,files(id,name,mimeType,size,version,sha256Checksum)",
      pageSize: "200",
      ...(cursor ? { pageToken: cursor } : {}),
    });
    const data = await read(await request(google + "?" + query, { headers }));
    return {
      next: data.nextPageToken,
      items: data.files.map((x: Record<string, string>) => ({
        id: id(x.id),
        name: x.name,
        dir: x.mimeType === "application/vnd.google-apps.folder",
        size: Number(x.size || 0),
        rev: x.version,
        checksum: x.sha256Checksum,
      })),
    };
  }
  if (p === "microsoft") {
    const endpoint =
      graph + (folder ? "/items/" + id(folder) : "/root") + "/children";
    if (
      cursor &&
      (!cursor.startsWith(endpoint + "?") ||
        new URL(cursor).origin !== "https://graph.microsoft.com")
    )
      throw Error();
    const data = await read(
      await request(cursor || endpoint + "?$top=200", { headers }),
    );
    return {
      next: data["@odata.nextLink"],
      items: data.value
        .filter((x: { remoteItem?: unknown }) => !x.remoteItem)
        .map(
          (x: {
            id: string;
            name: string;
            folder?: unknown;
            size: number;
            eTag: string;
          }) => ({
            id: id(x.id),
            name: x.name,
            dir: !!x.folder,
            size: x.size,
            rev: x.eTag,
          }),
        ),
    };
  }
  const data = await read(
    await request(dbx + "list_folder" + (cursor ? "/continue" : ""), {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(
        cursor
          ? { cursor }
          : { path: folder, limit: 200, include_mounted_folders: false },
      ),
    }),
  );
  return {
    next: data.has_more ? data.cursor : undefined,
    items: data.entries.map((x: Record<string, string>) => ({
      id: x.path_display,
      name: x.name,
      dir: x[".tag"] === "folder",
      size: Number(x.size || 0),
      rev: x.rev || "",
    })),
  };
}
export const max = 15 * 1024 * 1024;
export async function download(p: Provider, access: string, item: Remote) {
  if (item.dir || !(item.size > 0 && item.size <= max)) throw Error();
  const headers = { Authorization: "Bearer " + access };
  let r: Response;
  if (p === "google")
    r = await request(google + "/" + id(item.id) + "?alt=media", { headers });
  else if (p === "dropbox")
    r = await request("https://content.dropboxapi.com/2/files/download", {
      headers: { ...headers, "Dropbox-API-Arg": ascii({ path: item.id }) },
      method: "POST",
    });
  else {
    const data = await read(
      await request(graph + "/items/" + id(item.id), { headers }),
    );
    if (data.remoteItem || data.size !== item.size || data.eTag !== item.rev)
      throw Error();
    const url = new URL(data["@microsoft.graph.downloadUrl"]);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      ![
        ".sharepoint.com",
        ".1drv.com",
        ".onedrive.com",
        ".files.live.com",
      ].some((s) => url.hostname.endsWith(s))
    )
      throw Error();
    r = await request(url.toString(), {});
  }
  if (!r.ok || !r.body) throw Error();
  const reader = r.body.getReader(),
    chunks: Buffer[] = [];
  let length = 0;
  for (;;) {
    const x = await reader.read();
    if (x.done) break;
    length += x.value.length;
    if (length > item.size) {
      await reader.cancel();
      throw Error();
    }
    chunks.push(Buffer.from(x.value));
  }
  if (length !== item.size) throw Error();
  return Buffer.concat(chunks);
}

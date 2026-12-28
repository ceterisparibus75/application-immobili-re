import { hash } from "./cloud-drive/providers";
export type Service = "google" | "microsoft";
export function settings(p: Service) {
  const prefix = "MAIL_" + p.toUpperCase() + "_",
    origin = process.env.MAIL_CONNECT_ORIGIN,
    id = process.env[prefix + "ID"],
    secret = process.env[prefix + "SECRET"];
  const localPilot =
    process.env.NODE_ENV === "development" &&
    !process.env.VERCEL &&
    process.env.MAIL_LOCAL_PILOT === "1" &&
    origin === "http://localhost:35495" &&
    process.env.AUTH_URL === origin;
  if (
    !origin ||
    (!localPilot && !/^https:\/\/[a-z0-9.-]+$/.test(origin)) ||
    !id ||
    !secret
  )
    return null;
  const tenant =
    p === "microsoft" ? process.env.MAIL_MICROSOFT_TENANT_ID : undefined;
  if (
    p === "microsoft" &&
    (!tenant || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(tenant))
  )
    return null;
  return {
    id,
    secret,
    origin,
    tenant,
    redirect: origin + "/api/mail-connect/" + p,
  };
}
type Part = {
  filename?: string;
  body?: { attachmentId?: string; data?: string; size: number };
  parts?: Part[];
};
function flatten(part: Part): Part[] {
  return [part, ...(part.parts || []).flatMap(flatten)];
}
function safe(s: string) {
  if (typeof s !== "string" || !s || s === "." || s === "..") throw Error();
  return encodeURIComponent(s);
}
export type Folders = { drop: string; check: string; done: string };
export function mailbox(p: Service, access: string) {
  const gmail = p === "google";
  async function api(path: string, body?: object) {
    const url =
      (gmail
        ? "https://gmail.googleapis.com/gmail/v1/users/me/"
        : "https://graph.microsoft.com/v1.0/me/") + path;
    const r = await fetch(url, {
      headers: {
        Authorization: "Bearer " + access,
        "Content-Type": "application/json",
        ...(!gmail ? { Prefer: 'IdType="ImmutableId"' } : {}),
      },
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(7000),
      cache: "no-store",
      redirect: "error",
    });
    if (!r.ok) throw Error();
    return r.json();
  }
  async function create(name: string) {
    const result = await api(
      gmail ? "labels" : "mailFolders",
      gmail
        ? {
            name,
            labelListVisibility: "labelShow",
            messageListVisibility: "show",
          }
        : { displayName: name },
    );
    safe(result.id);
    return result.id as string;
  }
  async function list(f: Folders) {
    const base = gmail
      ? "messages?maxResults=50&labelIds=" + safe(f.drop)
      : "mailFolders/" + safe(f.drop) + "/messages?$select=id&$top=50";
    const ids = new Set<string>();
    let next = base;
    for (let i = 0; i < 10; i++) {
      const result = await api(next);
      for (const row of gmail ? result.messages || [] : result.value) {
        safe(row.id);
        ids.add(row.id);
      }
      if (gmail) {
        if (!result.nextPageToken) return [...ids];
        next = base + "&pageToken=" + safe(result.nextPageToken);
      } else {
        if (!result["@odata.nextLink"]) return [...ids];
        const link = new URL(result["@odata.nextLink"]);
        const skip = link.searchParams.get("$skip");
        if (
          link.origin !== "https://graph.microsoft.com" ||
          !skip ||
          !/^\d+$/.test(skip)
        )
          throw Error();
        next = base + "&$skip=" + skip;
      }
    }
    throw Error("Trop de messages en attente");
  }
  async function read(id: string, f: Folders, mode: "strict" | "receipt-occurrences" = "strict") {
    const path = "messages/" + safe(id);
    const data = await api(
      path +
        (gmail ? "?format=full" : "?$select=id,parentFolderId,isRead,flag"),
    );
    if (data.id !== id) throw Error();
    const places = [f.drop, f.check, f.done].filter((x) =>
      gmail ? data.labelIds.includes(x) : data.parentFolderId === x,
    );
    if (places.length !== 1) throw Error();
    const files: { name: string; bytes: Buffer; hash: string }[] = [];
    function add(name: string, b64: string) {
      const bytes = Buffer.from(b64, "base64url");
      if (
        !bytes.length ||
        !/\.(xml|pdf)$/i.test(name) ||
        files.length >= 20 ||
        files.reduce((s, x) => s + x.bytes.length, 0) + bytes.length > 4100000
      )
        throw Error();
      files.push({ name, bytes, hash: hash(bytes) });
    }
    if (gmail) {
      for (const a of flatten(data.payload)) {
        if (!a.filename) continue;
        if (!a.body || a.body.size > 4100000) throw Error();
        add(
          a.filename,
          a.body.attachmentId
            ? (await api(path + "/attachments/" + safe(a.body.attachmentId)))
                .data
            : a.body.data || "",
        );
      }
    } else {
      const result = await api(
        path + "/attachments?$select=id,name,size,isInline",
      );
      if (result["@odata.nextLink"]) throw Error();
      for (const a of result.value) {
        if (a.size > 4100000 || a.isInline) throw Error();
        const item = await api(path + "/attachments/" + safe(a.id));
        if (item.id !== a.id || item.name !== a.name) throw Error();
        add(a.name, item.contentBytes);
      }
    }
    if (
      !files.length ||
      (mode !== "receipt-occurrences" && new Set(files.map((x) => x.hash)).size !== files.length)
    )
      throw Error();
    return {
      files,
      place: places[0],
      fingerprint: hash(JSON.stringify(files.map((x) => x.hash))),
      flags: JSON.stringify(
        gmail
          ? data.labelIds.filter((x: string) => !places.includes(x)).sort()
          : [data.isRead, data.flag],
      ),
    };
  }
  async function move(
    id: string,
    f: Folders,
    expected: string,
    to: string,
    authorize: () => Promise<boolean>,
  ) {
    const before = await read(id, f);
    if (
      before.fingerprint !== expected ||
      ![f.drop, f.check, f.done].includes(to) ||
      !(await authorize())
    )
      throw Error();
    if (before.place !== to)
      await api(
        "messages/" + safe(id) + (gmail ? "/modify" : "/move"),
        gmail
          ? { addLabelIds: [to], removeLabelIds: [before.place] }
          : { destinationId: to },
      );
    const after = await read(id, f);
    if (
      after.place !== to ||
      after.fingerprint !== expected ||
      before.flags !== after.flags
    )
      throw Error();
  }
  return { create, list, read, move };
}

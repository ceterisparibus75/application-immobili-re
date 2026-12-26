"use server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireSocietyActionContext } from "@/lib/action-society";
import { allowed, operate, disconnect } from "@/lib/cloud-drive/sync";
import {
  config,
  authorization,
  nonce,
  supported,
} from "@/lib/cloud-drive/providers";
import { verifyUserPassword, REAUTH_LOCKED_MESSAGE } from "@/lib/bank-change";
import { encrypt } from "@/lib/encryption";
export async function driveAction(
  sid: string,
  op: string,
  arg: string,
  data: FormData,
) {
  const jar = await cookies();
  if (jar.get("active-society-id")?.value !== sid)
    redirect("/documents/drive?result=failed");
  const { userId: user } = await requireSocietyActionContext(sid, {
    module: "documents",
    permission: "write",
    minRole: "ADMIN_SOCIETE",
  });
  await allowed(user, sid);
  const dest = "/documents/drive?result=";
  if (["connect", "activate", "disconnect"].includes(op)) {
    const scope = "&operation=" + op;
    const password = data.get("currentPassword");
    if (typeof password !== "string" || !password)
      redirect(dest + "password" + scope);
    const error = await verifyUserPassword(user, password);
    if (error)
      redirect(
        dest +
          (error === REAUTH_LOCKED_MESSAGE ? "locked" : "password") +
          scope,
      );
  }
  if (op === "connect" && supported(arg)) {
    const c = config(arg);
    if (!c || new URL(c.origin).host !== (await headers()).get("host"))
      redirect(dest + "host");
    const state = nonce(),
      verifier = nonce();
    jar.set(
      "__Host-cloud-link",
      encrypt(
        JSON.stringify({
          user,
          sid,
          state,
          verifier,
          provider: arg,
          expires: Date.now() + 600000,
        }),
      ),
      { httpOnly: true, secure: true, path: "/", sameSite: "lax", maxAge: 600 },
    );
    redirect(authorization(arg, state, verifier));
  }
  if (op === "disconnect") {
    await disconnect(sid, user);
    redirect(dest + "disconnected");
  }
  if (op === "activate" && data.get("approve") !== "on")
    redirect(dest + "failed");
  if (op === "approveBoth" && data.get("confirmConflict") !== "on")
    redirect(dest + "failed");
  if (op === "scope") arg = JSON.stringify(data.getAll("category"));
  if (op === "pilot" || op === "original") {
    if (data.get("confirmPilot") !== "on") redirect(dest + "failed");
    if (data.get("destination") === "GED") op = "original";
    else if (op !== "pilot") redirect(dest + "failed");
    arg = String(data.get("reference") ?? "")
      .trim()
      .toUpperCase();
  }
  const attempt = nonce();
  let ok = false;
  try {
    ok = await operate(sid, user, op, arg, attempt);
  } catch {}
  redirect(dest + (ok ? "ok" : "failed&attempt=" + attempt));
}

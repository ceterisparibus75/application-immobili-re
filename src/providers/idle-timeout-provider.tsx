"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { signOut, useSession } from "next-auth/react";
import { clearAllSearchHistory } from "@/lib/search-history";

import { IDLE_TIMEOUT_MS } from "@/lib/session-idle";
const WARNING_BEFORE_MS = 60 * 1000; // Avertissement 1 minute avant

const ACTIVITY_EVENTS = [
  "mousedown",
  "mousemove",
  "keydown",
  "scroll",
  "touchstart",
  "click",
] as const;

export function IdleTimeoutProvider({ children }: { children: React.ReactNode }) {
  const { update } = useSession();
  const updateSession = useRef(update);
  useEffect(() => { updateSession.current = update; }, [update]);
  const nextPing = useRef(0);
  const [renewFailed, setRenewFailed] = useState(false);
  const ping = useCallback(async (force = false) => {
    if (!force && Date.now() < nextPing.current) return false;
    nextPing.current = Date.now() + 30_000;
    try {
      const session = await updateSession.current({ activity: true });
      if (session?.user?.id) return true;
    } catch { /* La prochaine interaction pourra réessayer. */ }
    nextPing.current = 0;
    return false;
  }, []);
  const warning = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const warningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showWarning, setShowWarning] = useState(false);

  const clearTimers = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (warningTimerRef.current) clearTimeout(warningTimerRef.current);
  }, []);

  const logout = useCallback(() => {
    setShowWarning(false);
    clearAllSearchHistory(window.localStorage);
    signOut({ redirectTo: "/login?reason=idle" });
  }, []);

  const scheduleTimers = useCallback(() => {
    clearTimers();
    warningTimerRef.current = setTimeout(() => {
      warning.current = true;
      setShowWarning(true);
    }, IDLE_TIMEOUT_MS - WARNING_BEFORE_MS);

    timerRef.current = setTimeout(logout, IDLE_TIMEOUT_MS);
  }, [clearTimers, logout]);

  const handleActivity = useCallback(() => {
    if (!warning.current) {
      void ping().then(ok => { if (ok && !warning.current) scheduleTimers(); });
    }
  }, [scheduleTimers, ping]);

  useEffect(() => {
    scheduleTimers();

    for (const event of ACTIVITY_EVENTS) {
      document.addEventListener(event, handleActivity, { passive: true });
    }

    return () => {
      for (const event of ACTIVITY_EVENTS) {
        document.removeEventListener(event, handleActivity);
      }
      clearTimers();
    };
  }, [clearTimers, handleActivity, scheduleTimers]);

  async function handleStayConnected() {
    const ok = await ping(true);
    setRenewFailed(!ok);
    if (!ok) return;
    warning.current = false;
    setShowWarning(false);
    scheduleTimers();
  }

  return (
    <>
      {children}
      {showWarning && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="bg-background border rounded-xl shadow-2xl p-6 max-w-sm mx-4 space-y-4">
            <h2 className="text-lg font-semibold">Session inactive</h2>
            <p className="text-sm text-muted-foreground">
              Vous allez être déconnecté dans moins d&apos;une minute pour des raisons de sécurité.
            </p>
            {renewFailed && <p role="alert">Renouvellement impossible. Vérifiez votre connexion et réessayez.</p>}
            <div className="flex gap-3">
              <button
                onClick={handleStayConnected}
                className="flex-1 px-4 py-2 text-sm font-medium text-white bg-primary rounded-lg hover:bg-primary/90 transition-colors"
              >
                Rester connecté
              </button>
              <button
                onClick={logout}
                className="flex-1 px-4 py-2 text-sm font-medium border rounded-lg hover:bg-muted transition-colors"
              >
                Se déconnecter
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

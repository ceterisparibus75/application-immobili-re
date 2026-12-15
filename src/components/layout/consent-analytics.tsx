"use client";

import { useEffect, useState } from "react";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { COOKIE_CONSENT_UPDATED_EVENT, readCookieConsent } from "@/lib/cookie-consent";


export function ConsentAnalytics() {
  const [consented, setConsented] = useState(false);

  useEffect(() => {
    const check = () => setConsented(readCookieConsent() === "accepted");
    check();
    window.addEventListener(COOKIE_CONSENT_UPDATED_EVENT, check);
    return () => window.removeEventListener(COOKIE_CONSENT_UPDATED_EVENT, check);
  }, []);

  if (!consented) return null;

  return (
    <>
      <Analytics />
      <SpeedInsights />
    </>
  );
}

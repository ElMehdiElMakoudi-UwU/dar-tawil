"use client";

import { useEffect } from "react";

/**
 * Registers /sw.js so the site can be installed as an app and shows an
 * offline page when there's no connection. Skipped in development, where a
 * service worker would only get in the way of hot reload.
 */
export function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .catch(() => {
        // Not being installable is never worth breaking the page over.
      });
  }, []);

  return null;
}

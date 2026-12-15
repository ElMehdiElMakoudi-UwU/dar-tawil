"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

const PIXEL_ID = "1945615616807979";

type Fbq = ((...args: unknown[]) => void) & {
  queue?: unknown[][];
  callMethod?: (...args: unknown[]) => void;
  push?: Fbq;
  loaded?: boolean;
  version?: string;
};
declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
  }
}

/** Sends an event to the Meta Pixel; a no-op before it loads or outside production. */
export function track(event: string, params?: Record<string, unknown>) {
  window.fbq?.("track", event, params);
}

/**
 * Meta Pixel for the ads manager. Pages change without a reload here, so the
 * PageView is sent on every path change, not only on the first load.
 * Skipped in development so local visits don't count.
 */
export function MetaPixel() {
  const pathname = usePathname();

  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!window.fbq) {
      // Meta's loader: queues calls until fbevents.js arrives and replays them.
      const fbq: Fbq = (...args) => (fbq.callMethod ? fbq.callMethod(...args) : fbq.queue!.push(args));
      Object.assign(fbq, { queue: [], push: fbq, loaded: true, version: "2.0" });
      window.fbq = window._fbq = fbq;
      const script = document.createElement("script");
      script.async = true;
      script.src = "https://connect.facebook.net/en_US/fbevents.js";
      document.head.appendChild(script);
      fbq("init", PIXEL_ID);
    }
    track("PageView");
  }, [pathname]);

  return null;
}

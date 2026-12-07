import type { MetadataRoute } from "next";
import { defaultLocale } from "@/lib/locales";
import { site } from "@/lib/site";
import { fr } from "@/content/fr";

/**
 * Makes the public site installable as an app (Edge/Chrome on Windows and
 * Android, "Add to Home Screen" on iOS). Served at /manifest.webmanifest.
 * The dark ground matches the icons, so the splash screen and the icon read
 * as one piece.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: `/${defaultLocale}`,
    name: site.name,
    short_name: site.name,
    description: fr.meta.description,
    lang: defaultLocale,
    dir: "ltr",
    start_url: `/${defaultLocale}`,
    scope: "/",
    display: "standalone",
    background_color: "#14100c",
    theme_color: "#fcfbf8",
    categories: ["food", "shopping"],
    icons: [
      { src: "/pwa/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/pwa/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      {
        src: "/pwa/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}

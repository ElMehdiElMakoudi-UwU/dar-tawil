import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Emits .next/standalone with its own minimal server — the container copies
  // that instead of node_modules, which keeps the image small.
  output: "standalone",
  poweredByHeader: false,
  // The month report was merged into the sales report (?month= carries over).
  async redirects() {
    return [{ source: "/gestion/admin/report", destination: "/gestion/admin/sales-report", permanent: false }];
  },
  // Kept as real node_modules in the standalone output (not bundled), so the
  // container's migration script can import the driver too.
  serverExternalPackages: ["postgres"],
  // The dev-only "N" badge defaults to bottom-left, on top of the back-office
  // user box at the foot of the sidebar.
  devIndicators: { position: "bottom-right" },
  experimental: {
    // Collections photos are uploaded through a server action. The browser
    // shrinks them first (~300 kB each); this leaves room for a batch.
    serverActions: { bodySizeLimit: "12mb" },
  },
};

export default nextConfig;

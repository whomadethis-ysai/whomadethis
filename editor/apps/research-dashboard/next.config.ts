import type { NextConfig } from "next";

// Static single-page export of the Astryx research dashboard. The same build serves two places:
//   /astryx/       local mode, served by research-dashboard/server.mts on 127.0.0.1
//   /dash/astryx/  hosted mode, uploaded to the pilot site by research-dashboard/build-hosted-astryx.mts
// DASH_BASE_PATH picks the place; the mode follows from it unless DASH_MODE says otherwise.
const basePath = (process.env.DASH_BASE_PATH ?? "/astryx").replace(/\/+$/, "");
if (basePath && !/^(\/[A-Za-z0-9._-]+)+$/.test(basePath)) throw Error(`DASH_BASE_PATH must look like /astryx, got ${basePath}`);
const mode = process.env.DASH_MODE ?? (basePath.startsWith("/dash/") ? "hosted" : "local");
if (mode !== "local" && mode !== "hosted") throw Error(`DASH_MODE must be local or hosted, got ${mode}`);
// DASH_DIST_DIR sends the static export to another folder inside this package (Next writes a
// custom distDir as the export destination when output is "export"), so the hosted build never
// touches out/, which the local server serves under /astryx/.
const distDir = process.env.DASH_DIST_DIR || undefined;
if (distDir && !/^out-[A-Za-z0-9._-]+$/.test(distDir)) throw Error(`DASH_DIST_DIR must look like out-hosted, got ${distDir}`);
const gitSha = process.env.DASH_GIT_SHA ?? "";
if (gitSha && !/^[0-9A-Za-z._-]+$/.test(gitSha)) throw Error("DASH_GIT_SHA has an invalid format");

const nextConfig: NextConfig = {
  output: "export",
  ...(distDir ? { distDir } : {}),
  basePath,
  trailingSlash: true,
  images: { unoptimized: true },
  // Read by app/layout.tsx and written into <meta name="dashboard-mode">, like the vanilla shell.
  env: { NEXT_PUBLIC_DASH_MODE: mode, NEXT_PUBLIC_DASH_BUILD: gitSha },
  // Don't let `next dev` write AGENTS.md here.
  agentRules: false,
  // The dashboard never ships source maps to the public site bucket.
  productionBrowserSourceMaps: false,
};

export default nextConfig;

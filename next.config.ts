import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";
import createNextIntlPlugin from "next-intl/plugin";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

const nextConfig: NextConfig = {};

const config = withNextIntl(nextConfig);

export default function nextConfigForPhase(phase: string) {
  // Only `next dev` needs the Cloudflare bindings proxy. Builds and production runs must not start Miniflare.
  if (phase === PHASE_DEVELOPMENT_SERVER) {
    // Local simulated bindings only: never reach production D1/R2 from local development.
    initOpenNextCloudflareForDev({ remoteBindings: false });
  }
  return config;
}

import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // the UI reads ../runs at request time; nothing to prerender from it
  poweredByHeader: false,
};

export default nextConfig;

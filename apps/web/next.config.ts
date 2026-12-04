import type { NextConfig } from "next";

const sharedConfig: NextConfig = {
  experimental: { useTypeScriptCli: false },
  allowedDevOrigins: ["localhost", "127.0.0.1"],
  transpilePackages: ["@dividend-radar/core", "@dividend-radar/contracts", "@dividend-radar/experience"],
};

const nextConfig: NextConfig = process.env.RADAR_WORKERS_EXPORT === "true" ? {
  ...sharedConfig,
  output: "export",
} : {
  ...sharedConfig,
  async rewrites() {
    const apiUrl = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:3001";
    return [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }];
  },
};

export default nextConfig;

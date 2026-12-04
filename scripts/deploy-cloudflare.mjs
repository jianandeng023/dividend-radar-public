import { spawnSync } from "node:child_process";
import { parseApiOrigin } from "../deploy/cloudflare/api-origin.mjs";

const origin = parseApiOrigin(process.env.RADAR_API_ORIGIN);
if (!origin) {
  console.error("请将 RADAR_API_ORIGIN 设置为 API 上游的 HTTPS origin，例如 https://api.example.com");
  process.exit(1);
}

const npmCli = process.env.npm_execpath;
if (!npmCli) {
  console.error("请使用 npm run deploy:cloudflare 运行部署命令");
  process.exit(1);
}

const result = spawnSync(process.execPath, [
  npmCli, "exec", "--yes", "--package=wrangler@4.171.0", "--",
  "wrangler", "deploy", "--config", "deploy/cloudflare/wrangler.jsonc",
  ...process.argv.slice(2), "--var", `RADAR_API_ORIGIN:${origin.origin}`,
], { stdio: "inherit" });

if (result.error) console.error("无法启动 Wrangler 部署命令");
process.exitCode = result.status ?? 1;

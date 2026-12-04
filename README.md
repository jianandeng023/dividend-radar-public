# 股息雷达 · Dividend Radar

![股息雷达项目封面，展示股息跟踪、档位提醒和持仓记账](docs/assets/dividend-radar-cover.webp)

股息雷达是面向 A 股股息投资者的自选看板、买入提醒和持仓账本。你可以用它跟踪股息率随股价的变化，设定自己的买入档位，并记录买卖成交和分红到账。

- **看股息**。按组管理自选股，查看当前股息率、分红历史、每股分红估算依据和下一档参考价。
- **设提醒**。按目标股息率设定买入档位，在接近或达到目标时接收提醒。支持站内提醒，并可配置微信服务号、Bark 和浏览器通知。
- **记账与复盘**。录入期初持仓、买卖和股息到账，查看平均成本、已实现盈亏、分红应收和实收。支持期初持仓导入和数据导出。

## 部署方式

| 方式 | 访问范围 | 运行位置 |
| --- | --- | --- |
| Cloudflare Workers 免费公网部署 | 浏览器通过 `workers.dev` HTTPS 地址访问 | Workers 托管网页，自托管主机运行 API、后台任务和 PostgreSQL |
| 本地 Docker Compose 部署 | 本机访问，可扩展到局域网或 Tailscale | 全部组件运行在自己的电脑或服务器上 |

先在 GitHub 的 **Code** 菜单复制仓库地址并克隆代码。下面的命令都在克隆后的项目根目录运行。

### 1. 公网部署 · Cloudflare Workers Free

Workers 提供 `workers.dev` 子域名。直接提供静态文件的请求免费，Free 套餐每日包含 10 万次 Worker 调用，本站的 `/api/*` 代理请求计入其中。登录、账本和提醒依赖自托管主机及其 HTTPS 隧道在线。[静态资源计费](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) · [Workers 免费限额](https://developers.cloudflare.com/workers/platform/limits/)

1. 按下方本地部署步骤启动 Compose，确认 `/api/health` 返回 `{"ok":true}`。按 ngrok 官方指南安装客户端，并在部署主机上添加自己账号的 Authtoken。然后运行下面的命令，把 `3000` 替换为 `.env` 的 `WEB_PORT`，记下终端 `Forwarding` 行中的 HTTPS 地址。保持隧道与 Compose 在线。[ngrok 安装与授权](https://ngrok.com/docs/start)

   ```bash
   ngrok http http://127.0.0.1:3000
   ```

   临时验证可选用 [Cloudflare Quick Tunnel 或 localhost.run](docs/自托管部署.md#临时验证隧道)。
2. 在自己的 Cloudflare 账号中[设置 `workers.dev` 子域名](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)，并选择一个 Worker 名称。使用 Node.js 24 和 npm 安装依赖，再完成 Wrangler 网页授权。授权完成后，确认 Wrangler 显示的是你的账号。

   ```bash
   npm ci
   npx --yes wrangler@4.171.0 login --device --browser=false
   npx --yes wrangler@4.171.0 whoami
   ```

3. 在同一终端中设置 Worker 名称和隧道地址。把示例 HTTPS 地址替换为第 1 步得到的地址。

   ```bash
   export RADAR_WORKER_NAME='dividend-radar'
   export RADAR_API_ORIGIN='https://your-tunnel.example.com'
   curl -fsS -H 'ngrok-skip-browser-warning: 1' "$RADAR_API_ORIGIN/api/health"
   ```

4. 在本机 `.env` 的 `APP_ORIGINS` 中追加 `https://<Worker名称>.<账号子域名>.workers.dev`。使用逗号分隔，保留原有来源，省略末尾斜杠。随后重建 API 容器以加载配置，再构建和发布网页。

   ```bash
   docker compose up -d --no-deps --no-build --pull never --force-recreate --wait api
   npm run build:cloudflare
   npm run deploy:cloudflare -- --name "$RADAR_WORKER_NAME" --dry-run
   npm run deploy:cloudflare -- --name "$RADAR_WORKER_NAME"
   ```

5. 打开 Wrangler 返回的 HTTPS 地址，检查首页和 `/api/health`，再用自己注册的账号登录。隧道地址变化时，更新 `RADAR_API_ORIGIN` 并重新发布 Worker。[Cloudflare 发布与回滚细节](docs/自托管部署.md#cloudflare-workers-发布)

### 2. 本地部署 · Docker Compose

准备 Docker、Docker Compose、Bash 和 OpenSSL。Windows 可在 WSL 中运行。初始化脚本会为当前 checkout 创建独立的 Compose 项目名、数据库密码和会话密钥，并将它们写入本机 `.env`。已有 `.env` 时会沿用现有配置。

```bash
bash scripts/init-local-env.sh
```

默认监听 `127.0.0.1:3000`。如果第一个实例已占用该端口，可在新 checkout 中运行 `bash scripts/init-local-env.sh 3100`。在项目根目录构建并启动 Web、API、后台任务和 PostgreSQL。

```bash
docker compose build api worker web
docker compose up -d --wait
docker compose ps -a
curl -fsS http://localhost:3000/api/health
```

数据库迁移随启动自动执行。健康检查返回 `{"ok":true}` 后，打开[本地股息雷达](http://localhost:3000)注册自己的账号。使用其他端口时，同步替换健康检查和浏览器地址。局域网或 Tailscale 访问、邮箱找回密码和通知渠道可按需配置。[访问配置、SMTP 与备份](docs/自托管部署.md)

首次构建需要访问 Docker 基础镜像和 npm 软件源。已有匹配依赖镜像的主机可使用[本地镜像构建方式](docs/自托管部署.md#构建)。

## 本地配置与数据

每个部署使用自己的 `.env` 和由 `COMPOSE_PROJECT_NAME` 标识的 PostgreSQL 数据卷。克隆源码后，首次启动会初始化空数据库。保留原来的 `.env`、项目名和数据卷即可继续使用自己的账号、持仓与提醒。

将 `.env`、数据库备份、数据导出和隧道凭据保存在自己的主机。`docker compose down` 保留数据库卷，`docker compose down -v` 会删除数据库卷。[备份与迁移步骤](docs/自托管部署.md#6-数据备份与恢复)

## 开发与验证

```bash
npm ci
npm run dev
```

`npm run dev` 启动 Next.js 前端。登录和数据操作需要运行对应的 API 与 PostgreSQL。在另一终端运行 `npm run verify`，可执行类型检查、应用测试、Cloudflare 代理测试、Web 构建和 Compose 配置检查。[部署总览](docs/前后端部署验收总览.md) · [开发记录](docs/开发记录.md)

## 项目结构

| 路径 | 作用 |
| --- | --- |
| `apps/web` | Next.js 用户界面 |
| `apps/api` | 认证、业务 API 和数据库迁移入口 |
| `apps/worker` | 行情、分红刷新及提醒投递 |
| `packages/core` | 股息率、账本和提醒计算 |
| `database/migrations` | PostgreSQL 迁移 |
| `deploy/cloudflare` | Workers 配置、API 代理和代理测试 |

## 许可证

项目代码采用 MIT 许可证，允许自行部署、修改和分发。分发副本或代码的实质部分时，请保留版权和许可声明。第三方依赖适用各自的许可证。[查看 MIT 许可证](LICENSE)

# Dividend Radar 项目说明

## 项目目标

Dividend Radar 是 A 股股息率自选股与买入提醒系统。用户可以注册账号、维护自选股和买入档位并查看提醒。系统负责按最新披露数据自动生成与更新可持续 DPS、刷新行情、计算股息率、监控和提醒，不自动选股或交易，也不提供人工填写 DPS 的入口。自动 DPS 统一按 `ROUND_HALF_UP` 保留两位小数，计算、写库与展示口径一致。

## 当前架构

- `apps/web/`：Next.js 前端，供 Workers 静态导出与本地 Next.js 服务使用。
- `apps/api/`：Express API、账号认证、业务接口、数据库迁移和一次性旧数据导入。
- `apps/worker/`：行情/分红刷新与定时提醒任务。
- `packages/core/`：股息率计算、买入档位、提醒状态机、Provider 和监控编排。
- `database/migrations/`：自托管 PostgreSQL schema 版本。
- `deploy/cloudflare/`：公开网页的 Workers 配置与同源 `/api/*` 代理。
- `docs/`：技术规格、开发记录、数据库说明和自托管部署流程。

公网网页由 Cloudflare Workers 发布。Docker Compose 在 WSL 主机运行 Express API、后台任务、PostgreSQL 和局域网 Web。历史账号与投资数据通过本地 JSON 导出文件一次性导入。部署和数据库流程见 `docs/自托管部署.md` 和 `docs/数据库说明.md`。
- **角色镜像（2026-11-06 拆分完成）**：`Dockerfile` 使用共享 `base` 依赖层 + `web` / `api` / `worker` 三个角色 target，`migrate` 复用 api 镜像、仅 `command` 不同；Compose 中每个服务使用自己的 `image` 与 `build.target`。原先「四服务共用一个镜像」的技术债已消除，各角色可独立重建、重启与回滚。标准构建需要 Docker Hub 和 npm registry 网络访问，离线环境使用 `scripts/build-local-image.sh`（`npm run build:images`）。

## 修改规范

- 开始前检查当前分支、工作区状态和已有改动。日常开发必须在 `dev` 分支，`main` 只接收验收后的阶段性改动。
- 保持 `packages/core` 为可测试的业务逻辑；HTTP、SQL、UI 不重复实现金融计算。
- 所有用户数据接口必须从服务端 session 获取用户 ID，并在每条 SQL 中按该用户隔离。禁止信任请求体里的 user ID。
- 提醒历史和提醒状态必须在同一数据库事务内写入；外部行情或推送失败不能伪造成功结果。
- 环境密钥不得提交或写入日志。部署变量参考 `.env.example`，运行和备份说明参考 `docs/自托管部署.md`。
- 变更接口、架构、数据库或部署行为时同步更新 `docs/开发记录.md` 及相应专题文档。
- 保留无关及并发中的用户修改；不要未经明确要求 push、发布、修改线上权限或删除外部数据。

## 验证

- 核心逻辑改动：按仓库开发记录验证测试和 TypeScript 类型。
- Web 改动：按 `apps/web/AGENTS.md` 阅读当前安装版本的 Next.js 文档后再编辑，并执行 Web 类型检查和构建。
- 数据库、API、worker 改动：使用临时 PostgreSQL 验证迁移与数据边界；不得针对用户的正式数据库做测试。
- 提交前检查 `git status`、`git diff` 和 `git diff --check`，确认提交不含密钥或无关变动。

## 提交约定

- **一次任务只创建一个 commit**：从任务开始到结束，无论改了多少文件、分了多少步骤，都只提交一次。禁止边做边提交，或把同一任务按文件 / 模块拆成多次提交；出问题时一次 `git revert` 即可整体回退，也便于审阅与定位。
- 提交时机：任务全部完成且验证通过后统一提交，不要在中间步骤提交。提交前按「验证」章节检查 `git status`、`git diff` 和 `git diff --check`，确认不含密钥或无关变动。
- 提交信息遵循下方「Git 提交规范」的 Conventional Commits 格式；subject 用中文，概括整个任务的目的与改动范围，而不是分步骤流水账。
- 在 `dev` 上提交；不因开发提交而自动同步 `main`；阶段结束后集中验收。
- 已有提交若确需合并或改写（amend、reset、squash），必须先征得用户确认，不自行改写历史。
- **Git 提交身份**由开发者通过仓库级 `git config --local user.name` 和 `user.email` 设置。

## Git 提交规范

提交信息遵循 Conventional Commits：`<type>(<scope>): <subject>`

- type 必填，常用：`feat` 新功能、`fix` 修 bug、`refactor` 重构、`docs` 文档、`chore` 杂项
- scope 可选，用模块名，如 `feat(dividend): ...`
- subject 用祈使句、不加句号、不超过 50 字符；type 用英文，subject 可用中文
- 不兼容变更在 type 后加 `!`，并在 footer 写 `BREAKING CHANGE: <说明>`

提交粒度：一次提交只做一件事，能独立回滚；不混入格式化 / 重命名与逻辑修改。

分支命名：`feat/<描述>`、`fix/<描述>`、`hotfix/<描述>`、`chore/<描述>`。

禁止：提交 `.env`、密钥、`node_modules/`、`__pycache__/`、构建产物；使用 `update`、`fix bug`、`修改` 等无信息量 message；对共享分支执行 `git push -f`。

示例：`feat(auth): 增加微信登录`、`fix(api): 修复分页参数越界`

## 部署与端口约定

- **所有后续网页公网发布使用 Cloudflare Workers**。测试演示使用样例数据。正式 Worker 从验收后的 `main` 提交构建，并将 `/api/*` 转发至正式 Compose 实例。GitHub 仓库用于代码托管。
- GitHub commit 上若出现第三方 App 写回的部署/预览 check，属于账号侧授权，需在 GitHub 控制台移除对应 App 对本仓库的访问，不要在仓库里新增配置绕过；这类配置只能跳过构建，无法移除 App check。
- 端口分工：`dev` 环境使用 **3000**，`main` 正式上线版使用 **3030**，两套互不混用；`COMPOSE_PROJECT_NAME` 也须各自隔离（dev 为 `dividend-radar`），不共用数据库卷。
- **实际部署地址保存在各实例的配置中**。README、文档和配置模板使用通用示例。Workers 域名变更时更新对应 API 的精确来源白名单并验收。仅网页发布可复用兼容的 API、数据和 HTTPS 上游。
- **在 `dev` 测试实例完成联调**。代码验证通过并提交后，部署到现有 Docker Compose 测试实例（`dividend-radar`，端口 **3000**），验证首页和 `/api/health`。网页公网预览使用 Workers。用户明确要求暂缓部署时按其要求执行。
- **正式版按用户授权发布**。`dev` 验收后将获准的提交同步到 `main`，从 `main` 构建并发布正式 Workers 网页。若涉及 API 契约或迁移，按本次发布范围同步更新正式 Compose 服务。
- 重建 `dev` 部署前先确认目标 compose 项目与端口，只操作 3000 对应的项目；`docker compose down -v` 会删除 PostgreSQL 数据卷，禁止使用。
- **Compose 镜像每个角色各留两个**。角色镜像为 `dividend-radar-web:local` / `dividend-radar-api:local` / `dividend-radar-worker:local`（migrate 复用 api 镜像，只覆盖 command）。每次部署验证成功后，每个角色只保留「上一版备份」和「当前最新」两个 tag。上一版 tag 为 `dividend-radar-<role>:local-backup-YYYYMMDD-<代号>`，当前运行版本保持 `dividend-radar-<role>:local`。同一次 Compose 整套构建的角色使用同一个 git SHA。只清理本项目镜像。
- 其余部署流程以 `docs/自托管部署.md` 为准。

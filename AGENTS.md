# 王者演武堂开发指南

王者荣耀 5v5 内战分队系统，基于 Next.js 15、TypeScript、Prisma/MySQL、Redis 与 PM2。

## 当前部署与客户端约定

- 当前以本地、局域网和 Docker Compose 容器化部署为主，同时支持电脑和手机页面。
- 用户只维护 `.env` 和 `compose.yaml`，模板为 `.env.example`；直接执行 `docker compose up -d`，首次构建可加 `--build`。
- Compose 原生读取 `.env`，声明服务、网络、持久挂载、每服务环境映射和资源限额。`COMPOSE_PROFILES` 由 MYSQL_MODE/OCR_MODE 选择 mysql-container/ocr-container，`COMPOSE_FILE` 选择基础或 rclone 叠加文件。
- Node.js 配置模块属于内部实现，只派生容器连接、路径和校验，不要求用户填写 JavaScript。Docker 连接从 MYSQL_* 构造，忽略只供原生部署的 DATABASE_URL。
- 可选宿主入口 `node scripts/compose.mjs` 负责初始化、完整容量检查、停写备份、更新、清理等增强操作，也读取同一 `.env`，自定义位置通过 `--env-file` 指定。旧 `.env.docker` 仅通过 `migrate-config --from` 显式迁移到 `.env`，不覆盖已有文件。
- 容器运行职责、数据归属和 OSS 边界见 `docs/架构/容器运行架构.md`；实施人员只从 `docs/运维/容器部署.md` 开始，不拼接历史部署文档。
- Web、Cron、MySQL、Redis、可选 OCR 按独立运行职责拆容器；电脑和手机共享同一 Web 服务、数据库和登录规则。
- Compose 支持 `MYSQL_MODE=container|external`、`OCR_MODE=off|container|external`；复用已有服务时不管理外部进程。Nginx 沿用宿主配置，Docker 与原生部署读取同一份 .env 中各自适用的配置键。
- 新增配置或发布流程必须验证本地 HTTP、局域网 PUBLIC_ORIGIN、电脑/手机跳转与 Cookie；不能默认要求公网域名或 HTTPS。
- 更新必须先构建、再停止写入并备份数据库/媒体/爬虫文件、再迁移和启动；日常停止不得删除持久卷。
- rclone/OSS 只承载业务文件、爬虫文件和导出备份；容器 MySQL/Redis 活动数据使用本地 Docker 卷，外部 MySQL 保持已有存储。挂载未就绪时必须阻止应用写入本地同名目录。
- 保留现有原生开发与 PM2 发布方式；生产数据库仍只能使用 `prisma migrate deploy`。

## 架构边界

唯一权威说明：[docs/架构/代码分层.md](docs/架构/代码分层.md)。

依赖方向：

```text
app / web → features → core
features → lib
```

- `src/app`：Next.js 页面与 API 适配。
- `src/web`：React UI、主题、布局和交互。
- `src/features`：业务用例与领域服务。
- `src/core`：纯算法；禁止依赖 React、Next.js、Prisma、Redis、文件系统或网络。
- `src/lib`：数据库、Session、Redis 等基础设施。
- 禁止把业务逻辑重新塞回 API Route，禁止跨层反向依赖。

## 常用命令

```bash
npm run dev
npm run dev:all
npm run build
npm run cron
npm run cron:dev
npm run sync-heroes
npx prisma generate
npx prisma migrate dev
```

源码开发使用 `npm run dev`；同时调试后台使用 `npm run dev:all`，仅调试后台使用 `npm run cron:dev`，手工开发同步使用 `npm run sync-heroes -- --dev`。开发入口选择 `NODE_ENV=development`，Docker／PM2 保持 `production`；模板不固定 NODE_ENV，`DEPLOY_ENVIRONMENT` 独立决定 HTTP／HTTPS 访问策略。

开发端口固定为 `8001`。最低运行时为 Node.js 24，不设版本上限；`.nvmrc` 默认选择 24，CI 验证 Node 24/26。数据库兼容门槛由 CI 的 MySQL 8.0/8.4 矩阵验证。

## 验证命令

```bash
npm run check:architecture
npm run typecheck
npm run test:core
npm run lint
npm run build
```

不得通过删除测试、关闭架构检查、`continue-on-error` 或大面积 `any` 掩盖失败。

## 数据库与 Secret

- Schema 变更必须提交新的 Prisma migration。
- 生产环境只允许 `prisma migrate deploy`，禁止 `db push`。
- 禁止删除或改写既有 migration。
- 禁止提交 `.env`、数据库备份、管理员凭据、Session Secret、Token 或真实生产连接信息。
- 测试 seed 在生产环境必须拒绝运行；管理员 seed 凭据只从 `SEED_ADMIN_*` 读取。

## 部署

当前容器路线直接使用 `docker compose up -d`，需要完整容量检查、备份和发布更新时使用 `node scripts/compose.mjs`；实施、验收和故障处理以 `docs/运维/容器部署.md` 为准。只有明确采用原生 PM2 时才使用 `scripts/deploy.sh`：基于 `main` 构建独立 release，备份成功后执行 migration，原子切换 PM2，并通过 `/api/health` 验证和回切。

- dirty production tree 必须人工处理，禁止自动 stash。
- Hero Sync 与发布解耦。
- 公网 Nginx/证书细节见 [docs/运维/反向代理与证书.md](docs/运维/反向代理与证书.md)。

## 目录与数据治理

- 项目目录职责和数据边界见 docs/架构/项目目录与数据边界.md，登记见 config/repository-layout.json。
- 测试统一放 tests 的对应分类；脚本统一放 scripts 的用途分类，常用薄入口保留在 scripts 根目录。
- 目录变动运行 npm run check:layout 与 npm run docs:inventory，并同步 npm、CI 和部署引用。
- 不得递归删除整个 .cache；其中 media、avatars 可能是实际业务存储。文件清理只使用已登记的固定白名单。
- 测试账号和比赛须按创建来源与关联记录核对，不能按常见昵称、日期或文件名包含 test 就删除。

## HTTP 入口与回归一致性

- Web 开发、原生和容器运行统一使用 scripts/runtime/web-server.mjs；不要绕过入口直接 next start，否则无法核验客户端 IP。
- 本地直连以 socket 地址限流；公网反向代理必须配置精确的 TRUSTED_PROXY_CIDRS，并由代理覆盖 X-Real-IP。
- CI 与本地共用 npm run check；数据库、OCR 和浏览器验收按环境独立运行。
- src/lib 不得依赖 features/web/app；共享认证状态规则位于 src/core/auth-state.ts。

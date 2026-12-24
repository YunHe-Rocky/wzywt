# 王者演武堂

[项目目录导读](导读.md) · [文档总导读](docs/导读.md) · [当前计划](docs/计划/当前计划总览.md) · [建议暂存区 tmp](docs/tmp/导读.md)

王者荣耀 5v5 朋友局与内战管理平台。把赛事报名、分路偏好、确定性分队、比赛档案和赛后交流放在同一个站点，支持电脑与手机访问，以及本地、局域网和云服务器部署。

[![CI](https://github.com/YunHe-Rocky/wzywt/actions/workflows/ci.yml/badge.svg)](https://github.com/YunHe-Rocky/wzywt/actions/workflows/ci.yml)

[部署手册](docs/运维/容器部署.md) · [产品规则](docs/产品/房间比赛与分队规则.md) · [维护指南](docs/运维/维护指南.md) · [更新日志](CHANGELOG.md)

## 功能概览

| 能力 | 说明 |
| --- | --- |
| 赛事与报名 | 创建和加入房间、邀请码、临时玩家、分路偏好及房间管理 |
| 确定性分队 | 优先满足分路志愿，再比较双方估计强度；相同输入可复现，结果显示偏好与强度依据 |
| 比赛档案 | 截图上传、可选六图 OCR、人工校对、草稿恢复、战绩提交与争议处理 |
| 英雄与装备 | 英雄、技能、皮肤和装备资料，以及后台同步任务 |
| 赛后交流 | 战斗动态、受限额保护的视频上传、评论与点赞 |
| 管理与访问 | 用户、公告、赛事和同步管理，桌面页面与手机页面共享账号和数据 |

当前产品是一房一局：一个房间完成一次报名、一次分队和一场比赛档案。分队强度来自用户资料估计，不代表已校准的胜率。完整规则见 [房间、比赛与分队规则](docs/产品/房间比赛与分队规则.md)。

## 部署与运行能力

- Docker Compose 分离 Web、Cron、MySQL、Redis 与可选 OCR；也可连接已有 MySQL/OCR，原生 PM2 路线继续保留。
- 自适应资源调度根据内存、CPU 和请求压力收缩内部任务，普通 API 与实时订阅分别限额，并回收空闲缓存和 Worker。可以选接云枢的项目只读预算，断连后继续按本机限制运行。
- 原生数据迁入 Docker 支持预览、空库导入、视频和头像逐文件校验及启动前核对数据库引用。已有数据时先看[容器部署手册第 5.1 节](docs/运维/容器部署.md#51-从原生部署迁入-docker保留视频头像和比赛历史)。
- 结构化日志包含请求、任务、进程和发布标识；健康检查区分存活与就绪，配合进程监督和有期限的优雅退出。
- 更新按构建、停写、备份、迁移、启动及电脑/手机入口检查执行；支持本地卷和经检查的 rclone/OSS 业务文件存储。

运行参数统一填写 `.env`，Docker Compose 自动读取并分配给各服务。具体预算、恢复条件和验收边界见 [资源调度与自动恢复](docs/运维/资源调度与自动恢复.md) 与 [部署手册](docs/运维/容器部署.md)。

## 技术栈

Next.js 15、TypeScript、Tailwind CSS、Prisma/MySQL、Redis、iron-session、PM2、node-cron。

## 容器部署

**Rocky Linux 使用 Podman** 时，先看[Podman 首次迁移与升级](docs/运维/容器部署.md#podman-首次迁移与升级)。有旧库时先执行 `prepare`，导入数据库和媒体后再执行 `up`。以下快速启动命令仅用于全新 Docker 环境。

用户配置只有 `.env` 和 `compose.yaml`。Docker Compose 主动读取 `.env`；内部 Node.js 模块处理连接派生、路径约定和启动校验，不需要用户编辑 JavaScript。实施手册见 [容器部署](docs/运维/容器部署.md)。

安装 Docker Desktop（Linux 容器）或 Docker Engine + Compose 2.20+ 后，在项目根目录执行：

```bash
cp .env.example .env
# 填写 .env 中的实际密钥和 PUBLIC_ORIGIN；手机使用服务器局域网地址。
docker compose up -d --build
docker compose ps
```

已有构建后的日常启动使用 `docker compose up -d`。模板默认本地 HTTP、容器 MySQL 和关闭 OCR；公网启用 HTTPS 时，在同一 `.env` 修改访问模式、域名及可信代理。`MYSQL_MODE` 和 `OCR_MODE` 自动选择 profiles，无需额外填写一套服务配置。

宿主已有 Node.js 24+ 时，也可用 `node scripts/compose.mjs init` 自动生成含独立随机密钥的 `.env`，替代手动复制填写密钥；已有配置不会覆盖。旧 `.env.docker` 可用 `node scripts/compose.mjs migrate-config --from .env.docker` 显式迁移，保留原密钥、路径和旧文件，并补齐直接 Compose 所需字段。

业务数据使用持久卷。已有 rclone/OSS 挂载的 Linux 主机，在 `.env` 修改以下已有字段，路径由实施人员核实：

```dotenv
STORAGE_MODE=rclone
COMPOSE_FILE=compose.yaml:compose.oss.yaml
OSS_MOUNT_PATH=/mnt/oss
OSS_DATA_PATH=/mnt/oss/wzywt
COMPOSE_BACKUP_DIR=/mnt/oss/wzywt/backups
```

媒体、头像及图鉴文件使用该挂载；MySQL、Redis 活动数据仍使用本地卷。复用已有数据库或 OCR 时，分别填写 `MYSQL_MODE=external`／`OCR_MODE=external` 和真实地址；外部 MySQL 的 `MYSQL_HOST` 必须替换默认的 `mysql`。Nginx 使用宿主现有安装。

完整宿主容量检查、停写备份、版本更新和测试数据清理由可选 Node.js 管理入口提供，需要宿主 Node.js 24+ 与 Compose 2.28+（推荐 2.30.1+），全部读取同一 `.env`：

```bash
node scripts/compose.mjs check
node scripts/compose.mjs backup
node scripts/compose.mjs update
```

直接 `docker compose up` 提供每服务资源限制及启动校验，不执行上述完整备份和宿主总预算检查。已有业务数据的发布更新按部署手册执行，避免跳过备份。

## 源码开发与环境选择

统一模板同时覆盖开发和部署。各开发、测试、正式项目副本分别维护自己的私有 `.env`，使用独立资源和密钥；模板已经按共享配置、源码开发、OCR、Docker、资源调度和测试边界分组。

| 场景 | 运行命令 | `NODE_ENV` | `.env` 的关键配置 |
| --- | --- | --- | --- |
| 源码热更新 | `npm run dev` / `npm run dev:all` | 开发入口使用 `development` | 本机独立开发库 `DATABASE_URL`、开发 Secret、`DEPLOY_ENVIRONMENT=local` |
| 本地完整构建验收 | `npm run build` 后 `npm start` | 正式构建使用 `production` | 本地连接与 HTTP 地址、显式 `MEDIA_STORAGE_DIR` |
| 局域网容器部署 | `docker compose up -d` | 容器固定 `production` | `MYSQL_*`、`DEPLOY_ENVIRONMENT=local`、服务器私网地址 |
| 公网部署 | Compose 或 PM2 发布脚本 | `production` | `DEPLOY_ENVIRONMENT=production`、HTTPS 地址、精确可信代理 |
| 自动化测试 | 对应 `test:*` 命令 | 测试进程按需使用 `test`，受测正式 Web 仍为 `production` | 本机独立 `_test` / `_ci` 库、测试专用文件目录与命令级授权 |

`NODE_ENV` 控制框架运行方式，`DEPLOY_ENVIRONMENT` 控制访问地址、代理和 Cookie 策略，二者不能混用。`.env` 不固定 `NODE_ENV`，也不要填写 `NODE_ENV=local`。当前 `compose.yaml` 运行正式构建；修改源码需要热更新时使用 `npm run dev`。

最低使用 Node.js 24（`.nvmrc` 默认选择 24，CI 验证 24/26），准备可访问的独立 MySQL 开发库。依赖安装以 `package-lock.json` 为准。首次运行按此顺序，已有 `.env` 时直接修改，不覆盖：

```bash
cp .env.example .env
# 先填写本机开发 DATABASE_URL 和独立随机 SESSION_SECRET（至少 32 字符）。
# 保持 DEPLOY_ENVIRONMENT=local，确认 PUBLIC_ORIGIN 与浏览器访问地址一致。
npm ci
npx prisma generate
npx prisma migrate dev
npm run dev
```

开发入口固定监听 `0.0.0.0:8001`，默认访问 `http://localhost:8001`；修改 `.env` 的 `HOST` / `PORT` 不会改变该开发命令。手机联调把 `PUBLIC_ORIGIN` 改为服务器实际局域网 IP，并放行 8001。需要后台任务时使用 `npm run dev:all`；单独开发 Cron 用 `npm run cron:dev`，手动同步用 `npm run sync-heroes -- --dev`。Docker 的 `mysql` / `host-machine` 是容器网络地址，不能照搬到源码开发的 `DATABASE_URL`。

源码开发可不配置 Redis 或 OCR；启用时使用独立开发服务。未配置媒体路径时，开发媒体位于 `.cache/media`，头像位于 `.cache/avatars`；这两处可能有业务内容。显式设置 `MEDIA_STORAGE_DIR` 后，头像默认跟随其 `avatars` 子目录，`AVATAR_DIR` 可另行覆盖。正式 `npm start` 必须配置持久媒体目录，PM2 发布和 Docker 分别自动使用各自的持久目录。

完整本机/虚拟机步骤、配置示例及隔离测试方法见 [本地开发与虚拟机测试](docs/运维/原生部署.md#本地开发与虚拟机测试)。

原生 PM2 的英雄／皮肤文件由发布脚本放入 runtime 的共享目录，release 更新后继续使用。旧实例首次迁入需要维护窗口，按 [原生图鉴迁入说明](docs/运维/原生部署.md#已有-pm2-实例的图鉴首次迁入) 执行；Docker 使用前述持久卷。

## 源码与 PM2 环境变量

| 配置 | 源码开发 | 原生正式运行 |
| --- | --- | --- |
| `DATABASE_URL` | 本机独立开发库及专用账户 | 实际业务库；发布前先备份 |
| `SESSION_SECRET` | 独立随机值，至少 32 字符 | 保持当前实例的私密随机值 |
| `DEPLOY_ENVIRONMENT` / `PUBLIC_ORIGIN` | `local` 与真实本机/局域网 HTTP 地址 | 公网为 `production` 与 HTTPS；内网构建验收可用 `local` |
| `TRUSTED_PROXY_CIDRS` | HTTP 直连留空 | 公网填写应用实际看到的代理对端 |
| `HOST` / `PORT` | `npm run dev` 固定 `0.0.0.0:8001`，不读取这两项覆盖 | 原生 `npm start` / PM2 使用；PM2 默认 `127.0.0.1:8001` |
| `MEDIA_STORAGE_DIR` / `AVATAR_DIR` | 可选独立开发文件目录 | 直接启动需设置媒体目录；PM2 发布自动使用 runtime 持久目录 |
| `REDIS_URL` / `REDIS_REQUIRED` | 可选；使用独立开发 Redis | 按实际依赖决定是否强制就绪 |
| `MATCH_OCR_ENDPOINT` / `MATCH_OCR_TOKEN` | endpoint 留空关闭，填写后连接实际开发服务 | 使用现有服务与令牌；Compose 服务选择另由 `OCR_MODE` 控制 |
| `HEALTH_DETAILS_TOKEN` | 按需启用 | 可选内部 readiness 令牌，仅通过请求头发送 |

`SEED_*`、`ALLOW_INTEGRATION_TEST_DATABASE` 与 `E2E_ALLOW_TEST_DATABASE` 属于隔离测试命令，不作为默认开发或正式配置启用。开发、测试、正式环境的库、Redis、Secret 和文件目录分别管理；`NODE_ENV=test` 本身不会隔离数据。部署路径、PM2、备份和 Nginx/TLS 的自动发现及可选覆盖见 [原生部署指南](docs/运维/原生部署.md)。

## 数据库 Migration

开发环境使用 `npx prisma migrate dev` 创建 migration。生产环境只允许：

```bash
npx prisma migrate deploy
```

禁止在生产环境使用 `prisma db push`，禁止删除既有 migration。

## 验证

```bash
npm run check
npm run lint
npm run build
```

`test:integration` 只允许本机且库名以 `_ci`/`_test` 结尾的隔离库；完整门槛、数据库矩阵和日志/恢复路径见维护指南。

## 架构与部署

- [维护者权威入口](docs/运维/维护指南.md)
- [代码分层架构](docs/架构/代码分层.md)
- [Docker Compose 运行架构](docs/架构/容器运行架构.md)
- [Docker Compose 部署与运维](docs/运维/容器部署.md)
- [房间、比赛与分队规则](docs/产品/房间比赛与分队规则.md)
- [依赖与 overrides](docs/运维/依赖治理.md)
- [原生 PM2 部署说明](docs/运维/原生部署.md)
- [健康检查与告警](docs/运维/健康检查与告警.md)
- [资源调度、内存回收与自动恢复](docs/运维/资源调度与自动恢复.md)
- [Nginx 与 SSL/TLS](docs/运维/反向代理与证书.md)
- [安全问题报告](SECURITY.md)
- [正式版本登记](docs/版本/导读.md)

容器部署使用：

```bash
node scripts/compose.mjs check
node scripts/compose.mjs update
```

明确采用原生 PM2、服务器已有代码和最小 `.env` 时使用：

```bash
bash scripts/deploy.sh --check
bash scripts/deploy.sh
```

两条路线不能在同一实例混用。PM2 脚本使用独立 release、数据库备份、`prisma migrate deploy`、原子切换、release-aware health 和失败回切；Compose 路线由 `scripts/compose.mjs` 管理容器、备份和迁移。Hero Sync 与代码发布解耦。`scripts/deployment/deploy-win.bat` 已停用。

## License

当前仓库未声明开源许可证。公开可见不等于允许复制、修改或再分发；是否开源及采用何种许可证由项目 Owner 决定。外部贡献前请先阅读 [贡献指南](CONTRIBUTING.md)，游戏素材与第三方数据的使用条件需单独核实。

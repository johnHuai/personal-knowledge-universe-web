# Vercel 部署

2026-10-10：0.4.0 已部署到用户团队 **johnsimthstar-5118**。正式首页：[Personal Knowledge Universe](https://personal-knowledge-universe-seven.vercel.app)，后台：[Knowledge Studio](https://personal-knowledge-universe-seven.vercel.app/studio)。

项目 personal-knowledge-universe，ID prj_HEpK0mCh9MRFG5ydoZLkj8A7pEsl，团队 ID team_1Y54xqoHocxnRbrW8IL1sbR6。0.4 首次正式部署 **dpl_HEtS9v7xDnRPe6R6a2he25tc1zCK** 已 READY 并绑定正式域名；证据 artifacts/v04-production-ready.log。此前 0.3 历史见 STATUS-v03.md。

## 已准备

- `vercel.json`：构建 Astro，静态资源来自 apps/web/dist/client，其余路径交给 api/index.mjs。
- `api/index.mjs`：同一个 Express API 和 Astro SSR，禁止用临时 SQLite 作为云端主库。
- 云端 SSR 直接按匿名权限读取 Supabase，不依赖 localhost:3001。
- `.vercelignore`：排除本地数据库、备份、环境文件、工具状态、日志、测试产物、.vercel 登录配置及本机 dist/.astro 编译产物。

0.4 GitHub CI 的 76 项后端测试、17 项浏览器测试和生产构建全部通过。Supabase 核心、MFA 和备份权限迁移已应用并通过真实角色测试。公网验收见 artifacts/v04-production-verification.json；备份恢复演练见 v04-cloud-backup-rehearsal.json。

根 public/downloads/knowledge-universe-obsidian.zip 由构建脚本生成。Astro publicDir 指向根 public，不是 apps/web/public；上线后必须验证 ZIP HTTP 200 和 manifest 版本。

首次构建发现框架依赖告警后，已升级 Astro 7.3.7 / Node adapter 11.1.7 / React integration 7.0.1，消除 critical/high/moderate 项；本地生产构建、25 项后端测试和 7 项浏览器测试通过。仍有 KaTeX 依赖链的低危项，详见 STATUS.md。

## 项目设置

当前项目根目录为仓库根目录。Node.js **24.x**，框架 Other，安装命令 npm ci，构建命令 npm run build，输出目录 apps/web/dist/client。源码位于私有仓库 johnHuai/personal-knowledge-universe-web，Vercel Git 集成已连接。首次 0.4 使用官方 CLI 62.2.0 发布，后续分支和 main 分别自动生成预览与正式部署。

在项目环境变量设置以下值（Preview 和 Production 均需要）：

| 名称 | 值 |
| --- | --- |
| DATABASE_MODE | supabase |
| SUPABASE_URL | blog2 的项目 URL |
| SUPABASE_PUBLISHABLE_KEY | blog2 的 publishable/anon key |
| SUPABASE_OWNER_EMAIL | 已在数据库授权的管理员邮箱 |
| COOKIE_SECURE | true |
| PUBLIC_SITE_URL | https://personal-knowledge-universe-seven.vercel.app |

URL/公开密钥已保存于本地 .env，可在管理界面使用；不要粘贴或上传完整 .env。**不设置**本机 HTTPS_PROXY、NO_PROXY、NODE_USE_ENV_PROXY、UNIVERSE_DB。不需要 service_role。

上述变量均已写入 Production 和 Preview。PUBLIC_SITE_URL 必须使用正式 HTTPS 地址，避免反向代理后 RSS/Sitemap 回退到 HTTP。更换正式域名时一起更新该变量、Supabase 回调和重新部署。

Vercel MCP 连接器本次创建项目返回 403；官方 CLI 经用户浏览器登录后创建和部署成功。已通过 project inspect 核对 owner/project。CLI 登录配置位于 .vercel/cli-auth，链接文件为 .vercel/project.json，均不上传。不要输出 auth.json 或上传整个 .env。后续部署仍需显式使用同一 --scope、--project 和 --global-config；CLI 操作前检查关联项目，部署后等待 READY 并检查正式域名。

## 邮箱回调

用户已确认在 Supabase Authentication → URL Configuration 保存正式地址与 /studio 回调。此配置由用户完成，当前工具不支持读取验证：
1. Site URL 设置为正式 HTTPS 站点。
2. Redirect URLs 加入正式地址的 /studio 和实际需要测试的 Preview /studio。
3. 本机测试可添加 http://127.0.0.1:3001/studio（只用于本机）。
4. 保持邮箱验证。网站注册入口和 /api/signup 均已关闭；新安装由项目所有者在 Supabase 控制台创建已授权邮箱的账号，当前项目无需再创建。

默认邮件服务可能限制收件人或频率；如收到发送失败，应由项目所有者检查 SMTP 配置或在 Authentication → Users 添加自己的已确认账号，不应放开其他用户管理权限。

## 上线验证

已检查首页作者、文章公式、搜索、404、登录入口、移动端、静态资源、HTTPS Sitemap/RSS，以及匿名管理/导出接口的 401。.env、.env.local、数据库和 CLI 配置 URL 均返回 404。

2026-10-10 最近一次查询已存在 1 个 Auth 账号。请在工作室用 john.simth.star@gmail.com 登录，需要时使用「忘记密码？」。助手未替用户触发真实找回邮件或修改密码。真实密码只由用户输入浏览器或插件，不写入测试脚本。对应 CRUD、导入、隐私逻辑及远程 RLS 的自动化证据见 STATUS.md。

公网地址、域名、HTTPS 实测、邮件回调、自动备份和监控的完成状态记录在 STATUS.md。

参考 [Vercel Node.js 函数](https://vercel.com/docs/functions/runtimes/node-js) 与 [Vercel 配置](https://vercel.com/docs/project-configuration/vercel-json)。

## 0.4 自动备份部署说明

以下描述 0.4 源码与部署要求；是否已在生产启用，以 `STATUS.md` 及工作室「运行状态」中的最近实际备份记录为准，不能仅凭保存计划判断成功。

1. 应用 `docs/V04-SQL-backups.sql` 对应的版本化迁移，创建私有 `knowledge-backups` 存储桶和备份任务表。该迁移不创建或修改管理员密码，也不需要 `service_role`。
2. 分别生成两个不同的至少 32 字符随机值，只在 Vercel **Production** 服务端配置 `BACKUP_JOB_SECRET` 和 `CRON_SECRET`。数据库 `app_private.backup_job_config.secret_hash` 仅保存前者的 SHA-256 十六进制摘要。不要把明文放入迁移、Git、浏览器变量或日志。
3. `vercel.json` 的 Cron 每日 UTC 02:15 调用 `/api/operations/cron`，Vercel 通过 `Authorization: Bearer CRON_SECRET` 认证。函数按保存的每日/每周计划和最近成功归档判断是否到期；默认计划关闭。Hobby 定时执行可能在该小时内偏移，不保证分钟级准时。
4. 数据库迁移、密钥和定时部署全部完成后才设置 `BACKUP_CRON_CONFIGURED=true`，重新部署。工作室选择私有云备份并启用计划；手动触发一次实际执行，检查归档存在并下载到隔离环境演练恢复。

服务端定时能力只能读取知识快照与原始附件，以及管理专用备份桶和归档记录；不能修改知识库、上传或删除原始附件。管理员的手动备份和下载仍受现有登录、MFA 与会话撤销约束。定时功能在服务端运行，不要求管理员保持浏览器开启。

每份完整 ZIP 包含私有/草稿/公开节点、配置、草稿历史、回收站及全部媒体附件，另带便于阅读的 Markdown 副本；登录会话、密码、恢复中间分块及备份任务密钥不会写入包内。自动保留最近 **7 份**成功的服务器归档，仅删除旧归档，不影响原笔记和附件。浏览器下载记录不会显示为服务器可下载归档，也不会推迟下一次云备份。

当前容量限制为：`universe.json` 最大 64 MB、ZIP 最大 100 MB、解压总量最大 250 MB、最多 20,000 个文件，其中原始附件总量最大 185 MB、附件最多 10,000 个。容量不足或任一附件读取失败时，任务记录失败并保留原数据，不能把部分归档标为成功。恢复通过小于 1 MB 的分块传输避开 Vercel 单次请求限制；大 ZIP 从 Supabase 私有存储获取 60 秒签名下载地址，避免经过函数响应体。

函数在本项目配置最长 300 秒。附件众多、带宽较慢或达到容量上限时，单次自动归档可能超时；此时应先保留可用手动副本，未来再扩展为流式/分批归档。不要用增大 HTTP JSON 限额来绕过平台限制。

验证材料：`tests/operations.test.mjs` 是本机独立备份/恢复与调度测试；`tests/supabase-backups.sql` 已在 `BEGIN` / `ROLLBACK` 中执行，验证真实 RLS 和受限能力，测试账户、附件元数据和配置均回滚。真实 Storage 归档上传、下载及匿名隔离通过；生产当前没有原始附件，图片/PDF 完整归档由隔离测试验证。Vercel Cron 登记启用、正式接口凭据认证及平台触发均通过。

## Git 工作流与回滚

私有仓库的 `.github/workflows/checks.yml` 在 push、PR 或手动触发时执行安装、Node 测试、生产构建和 Playwright。确认具体提交的 CI 通过后再将开发分支合入 main。Vercel Git 连接成功后，开发分支生成 Preview，main 生成 Production；GitHub CI 与 Vercel 构建各自运行，不能把一次构建成功等同于测试通过。

发布记录保留在 GitHub Actions 与 Vercel Deployments。回退页面代码可在 Vercel 的 Deployments 选择已验收版本并执行 Rollback；0.4 首次已验收部署是 dpl_HEtS9v7xDnRPe6R6a2he25tc1zCK。回滚不回退数据库和内容，不要恢复到不兼容当前 MFA/会话校验的旧代码。CLI 可使用 `vercel rollback <deployment-id>`，并带上本项目的 scope 与 global-config；回滚后 Vercel 可能暂停自动域名提升，再发布时应明确 Promote 所需版本。

恢复笔记内容使用工作室备份预检与分批恢复；先保留当前完整副本。数据库迁移不随 Git 回退自动撤销。

平台约束参考 [Vercel 函数限制](https://vercel.com/docs/functions/limitations) 和 [Cron 套餐及执行精度](https://vercel.com/docs/cron-jobs/usage-and-pricing)。

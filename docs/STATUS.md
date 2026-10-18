# 0.4 实施状态卡

## 笔记知识提取（2026-10-17 至 2026-10-18）

- 目标：不接入 AI 服务，保留原始笔记，依据 Markdown 结构提取定义、概念、定理、引理、命题、推论与猜想；生成正常知识节点、包含/相关/显式先修关系，以及可编辑的私有学习路线。
- 后台新增「知识提取」：来源筛选、分页、原文片段按需预览、候选勾选、关系和路线重算、确认保存。节点管理与导入页提供入口/提示。提取器接口预留后续 AI 扩展，当前不会调用 AI。
- 新结果默认私有草稿，原文不修改；来源与行号存入内部元数据。重复提取复用节点和同一自动路线；人工编辑保留，源知识块变化时跳过并提示核对。过期预览拒绝写入，批次事务原子保存。
- 路线遵循显式先修关系及已有先修关系；缺少依赖或存在循环时明确标记「建议阅读顺序」。包含来源笔记，补入显式外部先修。数量与预览大小超限要求分批，不截断正文。
- 公开阅读页新增「本文知识条目」与「来源笔记」，只根据公开目录和关系展示；内部来源字段、私有/草稿/仅链接来源不公开。
- 使用说明：`public/guides/knowledge-extraction.md`；后台说明区域提供下载。规则范围与限制、发布方式、重扫和改名处理均有说明。
- 验证证据：`tests/extraction.test.mjs`、`tests/extraction-reader.test.mjs`、`tests/extraction-ui.spec.ts`。初轮后端/阅读回归 100 项通过，生产构建通过；两项完整提取浏览器测试通过，涵盖改选、复用、路线顺序、390 px 布局、公开出处与过期预览拒绝。
- 本机 E 盘测试库/trace 曾发生 I/O 与 ENOENT，浏览器定向验收改用内存隔离库和系统临时目录（`artifacts/extraction-local.config.mjs`），正式 CI 继续使用原文件数据库配置。后续数学标题和快照稳定性回归、最终 CI/生产上线证据记录在 `artifacts/extraction/`；以实际验收结果为准。没有批量处理或发布任何真实私有笔记。
- 最终补充回归：含公式的标题和双链保留数学名称；云快照集合乱序不改变预览 token 或路线；单批写入预算留在云端 2000 次变更限制之内。完整后端/阅读回归 104/104 通过，桌面与手机截图已检查；正式上线仍以 CI 和生产验收记录为准。
- 最终生产构建通过；提取全流程与后台输入/自动保存/发布范围/编辑切换浏览器回归 7/7 通过。云端 CI 与正式站验收脚本：`artifacts/verify-extraction-production.mjs`，检查新增路由鉴权、说明文档、生产前端资源和移动登录，不写入真实笔记。

## 后台响应与发布修复（2026-10-16）

- 输入与 Markdown/KaTeX 预览分开更新，停顿 700 ms 后刷新预览；中文输入法组合期间不抢占回车。节点列表缓存，恢复副本延后写入并在离开时立即保留。
- 自动保存按顺序提交，保留请求期间的新输入；切换笔记后旧响应不能覆盖新编辑器。恢复副本按笔记分别保存。单篇保存直接更新当前后台数据，不再串行重载会话、整个知识库与公开目录。
- 后台入口不再等待公开站点目录；启动合并身份检查与数据读取。云端身份和权限并行验证，每次仍检查会话撤销。日常加载不传输历史版本/回收站；编辑历史、改名引用按需读取。分块数据最多并行读取三块，仍核对版本。
- 发布中心增加逐篇「发布范围」选项、保存状态、加载与重试提示。私有范围、未公开领域会显示具体原因。选择公开或仅链接分享只更新草稿，仍须勾选并点击「发布所选」才会上线。
- 线上只读数据量检查：37 个节点，正文 1,391,819 bytes；一篇笔记历史累计 805,793 bytes。未修改、发布或删除任何真实笔记。
- 全部后端测试 83/83 通过；生产构建通过。日志：`artifacts/studio-performance-tests.log`、`artifacts/studio-performance-build.log`。浏览器新增长公式笔记、登录请求、慢保存排队、切换笔记恢复与可见性发布回归；最终结果与上线记录见本轮验收补记。
- 限制：云端写入仍沿用完整快照和原子版本检查；网速及云端响应仍影响保存完成时间。没有绕过管理员认证、MFA、私有内容边界或版本冲突检查。
- 同机浏览器基准：11,552 字符、180 个公式、相同 18 字输入；输入至下一帧中位耗时由 240.6 ms 降至 6.5 ms，最大值由 354.2 ms 降至 19.3 ms。证据：`artifacts/studio-performance/before.json`、`after.json`；这是隔离本地测量，不代表各网络环境下的登录耗时。
- 首轮 Linux CI：后端和构建通过，浏览器 21/22 通过，含全部五项新增回归；剩余旧云登录测试仍模拟 `/api/session`，已更新为新的 bootstrap 返回结构，认证拒绝和无注册入口断言保留。重新检查结果：`artifacts/studio-performance/ci.json`；正式站验收：`artifacts/studio-performance/production-verification.json`（以实际生成记录为准）。本机完整回归曾出现测试文件 ENOENT/SQLite I/O 错误，未据此宣称完整本地通过。

## Obsidian 加载修复（2026-10-11，插件 0.4.1）

- 下载入口补充：根据用户截图，将说明列表中不明显的文字链接改为独立金色「下载 Obsidian 插件」按钮，带下载图标、版本号及安装说明；ZIP 文件名包含版本。界面与点击下载证据保存至 `artifacts/plugin-download-button/`。

- 用户反馈桌面 Obsidian 启用时「Knowledge Universe 加载失败」。只读核对本机安装目录，文件齐全、版本 0.4.0；实际加载器不会以插件目录解析 `require('./sync-core.cjs')`。旧 ZIP 在对应加载约束下复现缺失模块，证据 `artifacts/plugin-load-before.json`。
- 发布时使用 esbuild 将内部模块合并进 `main.js`，只保留 Obsidian 宿主 API 外部依赖。插件升至 0.4.1，下载入口标注版本，说明覆盖升级并保留 `data.json`。
- 原同步测试改为执行真正发布 ZIP 内的代码，拒绝额外运行时模块；新增启用、设置页及命令注册回归。插件和同步相关 **14/14**、生产构建、下载与导入备份浏览器检查 **1/1** 通过，证据 `artifacts/plugin-v041-tests.log`、`artifacts/plugin-v041-build.log`、`artifacts/plugin-v041-browser.log`。上线记录保存至 `artifacts/plugin-v041-production.json`（以实际生成的记录为准）。
- 本轮没有更改用户知识库或启用插件；需要用户覆盖升级后在自己的 Obsidian 中启用并登录。
- 首次云端检查的插件与后端测试通过，后台浏览器用例连续两次保存误用旧成功提示，提前导航后被未保存保护阻止。检查脚本现等待本次编辑器保存关闭；本地该用例 **1/1** 通过，证据 `artifacts/plugin-v041-studio-check.log`。失败记录保留在 `artifacts/plugin-v041-ci-failure/`。

日期：2026-10-10。目标：完成用户确认的全部九项升级及阅读细节，推送新私有仓库并更新现有正式站点。

## 九项实现

1. 全后台未保存保护与恢复、登录过期保留输入、完整私人草稿阅读预览。
2. 旧地址和历史名称、别名、改名影响提示、双链/附件/引用/重复标题检查。
3. 完整 ZIP、预检、历史、每周私有云备份、分块恢复与续传、保留 7 份归档。
4. 首页文案与模块排序/数量、重点领域、自定义领域模板、日期/选项/关联节点/Markdown 字段。
5. PDF、作者/年份/DOI/版本、BibTeX/RIS、引用与反查、PDF 页码。
6. 符号和约定、常用宏、定理假设与陈述、多种证明、稳定节点定位。
7. Obsidian 待同步、上次同步、逐文件日志、重试、忽略规则、PDF 与元数据往返、预览后并发保护。
8. 手机收件箱、私有中英别名搜索与片段、今日复习、习题历史、未解决问题。
9. GitHub 测试工作流、运行/存储/备份/版本面板、会话撤销、MFA 登录与重置保护；发布连接状态见下文。

阅读细节：位置恢复、打印、移动端长标题与公式、图片说明和放大、空页面引导。

## 本轮验证

- 全量 Node 测试 **76/76**：artifacts/v04-tests-final.log。
- 生产构建通过，插件重新打包为 **0.4.0**：artifacts/v04-build-final.log。
- GitHub Linux CI 全量通过：76/76 Node 测试、生产构建、17/17 浏览器用例。运行 https://github.com/johnHuai/personal-knowledge-universe-web/actions/runs/38054219197；artifacts/v04-github-ci.log。
- 核心与备份 SQL 角色测试通过，所有测试账号、媒体及设置回滚：tests/supabase-v03.sql、supabase-v04.sql、supabase-backups.sql。
- 第一份真实私有云备份成功：d0a14093-e3c0-4a42-b1a4-bd1a3ad99f2e，20,043 bytes。下载后在隔离内存库恢复 8 领域、14 节点、10 关系和 2 路线；匿名 Storage 下载被拒绝。证据 artifacts/v04-cloud-backup-rehearsal.json；副本保存在 data/backups/。
- 真实库当前无附件；图片/PDF 完整性与恢复由隔离测试验证，真实 Storage 归档上传/下载通过。没有恢复覆盖线上内容。

## 配置与发布进度

迁移已应用：20261010005412_lifetime_knowledge_v04、20261010071433_scoped_backups_v04、20261010125901_private_backup_functions_v04。本地历史文件名已与远程记录对齐，禁止重复初始化。

管理员权限在服务端与 RLS 双重验证有效且未撤销的 session_id，绑定 MFA 后要求 aal2。定时备份使用独立受限能力，不使用 service_role；密钥只存于忽略的本地文件与 Vercel Production。

每周计划和生产任务凭据已配置，首次归档与恢复演练通过。Vercel 已启用每日 UTC 02:15 的调度，由函数按每周周期判断是否生成归档；正式 Cron 匿名 401、带凭据 200，未到期正确跳过。平台触发执行成功，证据 artifacts/v04-crons.json、v04-production-cron.json、v04-cron-platform-run.log。

用户选择的新私有仓库：https://github.com/johnHuai/personal-knowledge-universe-web，源码与交付文档已推送，CI 通过。原 public pnpm/Turbo 仓库不修改。Vercel 已成功连接新私有仓库（artifacts/v04-git-vercel-connect.log）；开发分支对应 Preview，main 对应 Production。GitHub 测试与 Vercel 构建各自运行，合入 main 前检查对应提交的测试结论。

0.4 首次正式部署 **dpl_HEtS9v7xDnRPe6R6a2he25tc1zCK** 已 READY，绑定 https://personal-knowledge-universe-seven.vercel.app。预览 dpl_9W5RHHumGKjYwQy6mKFUZCyFxC6V 亦 READY，并通过目录、权限及插件验收。正式桌面/390px 手机验收通过，页面运行错误 0；证据 artifacts/v04-production-ready.log、v04-production-verification.json。阅读主题测试先等待页面交互就绪再点击，产品无需修改。

最新 Security Advisor：两张 app_private 内部表无客户端 policy 是有意完全拒绝访问；公开特权函数告警已消除。Auth 平台仍有“泄露密码保护未启用”的既有提醒，未修改平台账号配置。

## 当前限制

- 未访问用户真实 Obsidian Vault，插件使用隔离样本验证；本机安装、登录和真实 MFA 绑定由用户完成。
- 运维错误摘要是当前函数进程内记录，不是外部全天候告警服务。
- ZIP 100 MB、解压 250 MB、知识 JSON 64 MB、单附件 3 MB；恢复分批提交，完成批次不自动回滚。大型归档可能达到 300 秒函数限制，未作超大知识库压力测试。
- OAuth、语义搜索和无人值守 Obsidian 实时同步不在本轮九项交付中。

---

# 以下为 0.3 历史记录（已由上方 0.4 状态更新）

日期：2026-10-09。版本：0.3.0。目标：完成用户确认的全部七组升级及细节，并更新现有 Vercel 正式站点。

## 登录入口补丁（2026-10-09）

用户截图指出管理员已经注册后仍显示“首次使用”。根因是 canSignup 只检查配置邮箱是否存在，没有表示初始化完成。已删除云端注册界面，canSignup 固定 false，/api/signup 显式返回 403 且不调用 Supabase Auth；保留已有账号登录、邮件找回、本机独立首次设置。

本轮实际只读核对：Auth 账号 1、已授权管理员 1、邮箱白名单 1、固定 UUID 白名单 0；唯一授权邮箱是 john.simth.star@gmail.com，且已验证。没有修改账号、密码或数据库授权。网站关闭注册不代表已修改 Supabase Auth 平台的全局注册配置；平台账号也不自动具有网站管理权限。

生产构建成功（artifacts/login-fix-build.log）、后端专项 19/19 通过（login-fix-backend.log）、浏览器 3/3 通过（login-fix-browser.log）。覆盖陈旧 canSignup=true 时仍无注册入口、未授权用户不能进入后台、密码找回往返，以及本机初始化/管理。补丁部署 dpl_E1T8bmAAmo2RLsEtTrHYYBJzv7W9 已 READY 并绑定正式域名（login-fix-ready.log）。正式站点实测 canSignup=false、空 JSON 注册请求 403、匿名后台 401，桌面/手机登录页无注册按钮、找回密码往返正常，页面错误 0（login-fix-production.json；login-fix-desktop.png、login-fix-mobile.png）。未发送真实注册或重置邮件。

## 用户确认与范围

- 作者刘怀睿，Supabase blog2（fddfrkbjqphtcglccvxr），唯一管理员 john.simth.star@gmail.com。
- 用户已授权实现、数据库迁移与生产部署；Site URL 和 /studio 邮件回调由用户确认保存。
- 保留原内容、领域、关系、可见性；初始内容仍标注演示。没有批量公开用户私人文件。

## 七组升级

| 范围 | 已实现 | 主要位置 |
| --- | --- | --- |
| 内容可靠性 | 自动保存、关闭恢复、离开提醒、版本差异/恢复、回收站、完整图片备份/恢复和 Markdown ZIP | server/workspace.mjs、server/backup.mjs、apps/studio/src/TransferPanel.tsx |
| 发布流程 | 独立工作草稿与线上版本、发布检查/差异、批量发布、并发版本保护 | server/workspace-routes.mjs、apps/studio/src/PublishingPanels.tsx |
| 数学编辑 | 分栏 Markdown、双链补全、图片粘贴拖放、学术模板、公式编号/引用/复制、折叠证明提示 | apps/studio/src/MarkdownEditor.tsx、packages/ui/src |
| 知识整理 | 领域树/列表、批量领域与标签调整、整理筛选、收藏/固定、导入后定位 | apps/studio/src/NodeWorkspace.tsx |
| Obsidian | 持久领域映射、冲突差异、重命名识别；原生插件预览推送/拉取和双端冲突保护 | server/import.mjs、server/extensions.mjs、plugins/obsidian-knowledge-universe |
| 学习系统 | 学习状态与掌握程度分离、章节/习题/疑问/复习日、继续学习 | apps/studio/src/LearningPanel.tsx |
| 前台体验 | 阅读主题/字号宽度、概念预览、有序专题、领域编排、项目专页、图谱持久布局/专题/邻居 | apps/web/src、apps/studio/src/CurationPanel.tsx |

细节：内部导入/工作区字段不公开；未列出图片按文章链接授权；密码找回/重置；公共摘要目录、按需正文、分页搜索和限量图谱。

## 数据库与权限

- 已应用 supabase/migrations/20261009010717_knowledge_workbench_v03.sql 到 blog2；不应重复执行。
- knowledge_workspace 仅站长可访问；RPC 清理公开元数据，匿名不能通过直接查询 nodes 绕过过滤。Storage 与媒体表同步检查文章引用。
- 迁移后真实 Postgres 角色测试通过，临时数据全部回滚。证据 tests/supabase-v03.sql、artifacts/v03-cloud-verification-0.json。
- 最近一次只读核对：8 领域、14 节点、10 关系、0 工作区记录、1 个 Auth 账号。真实账号已经存在，无需要求用户再次注册。
- Security Advisor 仅保留 Auth 的 leaked password protection 未启用提醒，无应用表/RLS 告警。证据 artifacts/v03-cloud-verification-1.json。
- 迁移前云端内容备份 data/backups/pre-v03-cloud-20261008.json；原本机 SQLite 和早期备份继续保留。

## 验收证据

- 最终生产构建成功：artifacts/v03-build-delivery.log。
- 后端 41/41 测试通过：artifacts/v03-tests-delivery.log。
- 完整浏览器套件 12/12 通过：artifacts/v03-browser-final.log。
- 修复插件静态目录后专项浏览器 1/1 通过：下载 ZIP 的 0.3.0 manifest，以及笔记和图片完整备份恢复。证据 artifacts/v03-transfer-delivery.log。
- 正式部署 READY，生产域名绑定已确认：artifacts/v03-vercel-delivery-ready.log。
- 正式域名 HTTP 与桌面/390px 手机浏览器验收通过：公开摘要与内部字段清理、服务端搜索/图谱、匿名后台与备份 401、敏感文件 404、插件 ZIP 下载、页面加载与搜索交互、公式与阅读偏好持久化、手机无横向溢出、登录和找回密码入口。页面运行错误为 0。证据 artifacts/v03-production-verification.json；截图 v03-production-reader.png、v03-production-mobile.png、v03-production-studio.png。

## 当前部署

- 首页：https://personal-knowledge-universe-seven.vercel.app；后台：https://personal-knowledge-universe-seven.vercel.app/studio。
- 项目 prj_HEpK0mCh9MRFG5ydoZLkj8A7pEsl，团队 team_1Y54xqoHocxnRbrW8IL1sbR6。
- 当前生产部署 dpl_E1T8bmAAmo2RLsEtTrHYYBJzv7W9，READY，包含关闭管理员注册入口的修复。七组升级原始部署 dpl_2jBzQuBiTiZfxGRDG3LU9ZNAGSeG 保留作历史记录。
- 使用已登录的官方 CLI 62.2.0 和明确项目/团队发布。没有输出登录令牌或上传 .env、本机数据库、备份与测试产物。
- Astro publicDir 指向根 public；插件 ZIP 必须打包到 public/downloads，不能放 apps/web/public。下载问题已修复并补充回归测试。
- 部署仍使用源码快照，尚未连接 Git 仓库自动部署。Node >=24.5 <25、Astro 7.3.7；不要回滚到早期未修补框架的版本。

## 实际边界与下一步

- 原生 Obsidian 插件可下载；尚未安装到用户真实 Vault 并执行真实同步。用户登录后可先用一篇笔记验证。推送与拉取由命令显式触发，不是无人值守后台实时同步。
- 真实管理员密码与邮件投递未由助手代测；认证逻辑有模拟测试，云端权限经过实际数据库角色测试。未触发真实找回邮件或更改用户密码。
- 历史保留最近 60 版；在线恢复知识数据上限 3.5 MB、ZIP 100 MB、解压 250 MB。图片分离上传，失败可能留下可整理的未引用图片。
- 未进行大规模压力测试；OAuth/MFA、语义搜索、PDF 引文库、超大 Atlas、自动云备份/监控和 Git 自动部署属于后续扩展，不是本轮七组交付范围。

操作说明见 USER-GUIDE.md；架构与接口见 IMPLEMENTATION.md；部署操作见 DEPLOYMENT.md。0.2 历史验证保存在 artifacts/phase2-*、deploy-security-* 和 vercel-production-verification.json。

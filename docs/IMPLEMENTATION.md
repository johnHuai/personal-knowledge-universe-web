# 实施说明

## 范围与决策

根据完整 72 节计划分阶段建设。2026-10-06 交付本地 MVP，2026-10-07 推进 0.2.0。2026-10-09 完成 0.3.0 的七组升级实现；作者刘怀睿，继续使用 Supabase blog2 和唯一管理员邮箱白名单。最新部署与验收结果见 STATUS.md。

Astro + React + TypeScript monorepo，Express 提供 API。DATABASE_MODE=local 使用 SQLite，supabase 使用 Postgres/RLS/Auth/Storage。后台保持同站点 /studio，采用 CSS 设计变量。2026-10-08 已部署到用户 Vercel 团队，正式地址 https://personal-knowledge-universe-seven.vercel.app。

## 接口

共享模型在 packages/knowledge/src/types.ts。

- GET /api/state：公开状态，始终按匿名权限读取。
- GET /api/admin/state：完整状态，要求站长会话。
- GET /api/entries/:slug：已发布 public/unlisted 单条正文，检查祖先领域。
- GET /api/session：authenticated、needsSetup；云端另有 mode=supabase、canSignup。
- POST /api/setup：仅本机 local 首次设置；云端禁止。
- POST /api/login：云端使用 email/password，验证邮箱与数据库管理员授权。/api/session 的 canSignup 固定为 false；/api/signup 保留显式 403，兼容旧页面请求且不触发 Auth 注册或邮件。
- POST /api/logout：清理会话。
- POST、PUT/:id、DELETE/:id：domains、entries、relations、roadmaps、content-types、relation-types。
- PUT /api/settings：网站和作者信息。
- POST /api/import/preview：来源名称、目标领域、文件/资产指纹 → 操作预览及 revision。
- POST /api/import：带 revision、conflict decisions 及媒体映射提交。默认私人草稿，不自动发布。
- GET/POST /api/media：管理员列表/上传；GET/DELETE /api/media/:id：按公开引用决定读取，删除需站长且无引用。
- GET /api/export：完整内容 JSON，需登录。
- GET /sitemap.xml、/feed.xml、/robots.txt：公开页面元信息。

## 云端一致性

universe_state RPC 提供与本地一致的模型。站长操作在临时内存 SQLite 中复用业务验证，之后以最小差异调用 mutate_universe。Postgres 事务中的 revision 锁防止并发覆盖。标签、路线步骤和节点一起原子保存。内存事务支持嵌套保存点，供同步时替换旧关系使用。

SSR 在 Supabase 模式直接使用匿名 RPC，无 localhost 依赖；cookie 只供后台操作，绝不注入公开 SSR 查询。云端密钥不放入 PUBLIC_* 或客户端构建。

## 导入与媒体

同一 sourceId + 规范化相对路径表示同一来源笔记；0.3 新增 universe_id 稳定身份，以及唯一原文指纹的重命名匹配。内容指纹采用稳定的对象键排序，并忽略标签顺序，避免数据库序列化导致误报。导入预览具有版本检查与逐项冲突选择；对已发布笔记的更新进入独立工作草稿，保持线上版本，相关关系也暂存到发布时应用。WikiLink 解析避免改写代码和公式中的示例。

图片分次上传，文件名和 MIME 内容校验，拒绝 SVG 和路径穿越。数据库/Storage RLS 允许匿名读取已公开节点引用的图片；未列出内容必须携带具体文章 slug，经 base64 UTF-8 请求头传递至数据库核对引用及领域权限。失败的导入可能留下未引用图片，管理员可以清理。旧 JSON 内容导出不含图片；0.3 完整 ZIP 和 Markdown ZIP 包含图片。

## 0.3 工作区与发布

server/workspace.mjs 把工作草稿、最近 60 个版本、回收站、学习记录、图谱布局和编排配置保存在 owner-only 工作区。SQLite 和云端共享业务规则，Supabase 的 knowledge_workspace 开启 RLS。保存草稿不修改线上条目；发布具有版本检查，批量操作原子提交。恢复历史先成为草稿，回收站恢复保持私有。

迁移 supabase/migrations/20261009010717_knowledge_workbench_v03.sql 已应用到 blog2。mutate_universe 包装原事务加入工作区差异；public RPC 明确筛选公开字段，匿名不能通过直接查 nodes 绕过内部元数据清理。旧 RPC 保留兼容入口，核心权限函数设定空 search_path。

新增接口：

- /api/workbench/*：编辑快照、草稿、历史、发布检查/批量发布、回收站和批量整理。
- /api/workspace/*：登录账号的偏好、映射、学习、布局及编排配置。
- /api/public/catalog、/search、/graph、/entries/:slug：摘要目录、分页搜索、限量图谱及按需正文。SSR 使用相同匿名 RPC。
- /api/backup、/api/backup/preview、/api/backup/restore：完整备份、恢复预览与状态摘要校验；恢复保留其他记录，知识数据最大 3.5 MB，图片分离上传。
- /api/obsidian/*：插件会话、索引、推送/拉取预览与媒体。Bearer 认证仅限插件路由，仍校验管理员身份；不开放通用后台 Bearer 入口。
- /api/forgot-password、/api/reset-password：管理员密码找回/重置，重置后撤销旧会话。

plugins/obsidian-knowledge-universe 为原生 Obsidian 插件。同步先预览，本地与远端版本均检测冲突；会话只驻留内存。scripts/package-obsidian.mjs 打包到根目录 public/downloads，由 Astro publicDir 复制到构建输出。尚未在用户的真实 Obsidian Vault 内安装验收。

完整备份合并恢复采用预览后的状态摘要防止覆盖并发编辑；图片上传不在数据库事务内。浏览器限制 ZIP 100 MB、解压总量 250 MB。导入、草稿、历史和回收站引用的图片都不能误删。详细交互与限制见 USER-GUIDE.md。

## 验证与交接

运行 npm test、npm run build、npm run test:e2e。浏览器测试启动生产产物，使用独立 SQLite 和 5173 端口，不写入 blog2；需要先构建。本地云端预览可以同时运行在 3001。

实际完成状态、结果和限制以 [STATUS.md](STATUS.md) 为准；部署步骤见 [DEPLOYMENT.md](DEPLOYMENT.md)。

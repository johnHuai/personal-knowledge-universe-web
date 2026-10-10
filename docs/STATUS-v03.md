# 实施状态卡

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

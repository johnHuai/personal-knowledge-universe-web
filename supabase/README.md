# Supabase 运行与权限

2026-10-07 已将本项目接入用户创建的 **blog2**（`fddfrkbjqphtcglccvxr`）。项目没有被重新创建，也没有修改用户另一个名为 blog 的项目。

## 已执行

- `20261007022820_knowledge_universe_foundation.sql`：关系数据模型、RLS、唯一管理员邮箱白名单、状态读取及原子修改 RPC、私有 knowledge-media bucket。
- `20261007071914_knowledge_runtime_hardening.sql`：路线步骤复合主键、将特权读取函数移至私有 schema、关闭不必要的客户端执行权限。
- `20261009012213_knowledge_workbench_v03.sql`：独立草稿、历史、回收站及私人工作区。
- `20261010005412_lifetime_knowledge_v04.sql`：MFA、会话撤销、旧地址、公开站点配置、搜索及 PDF 引用权限。真实数据库角色测试通过，样本全部回滚。
- `20261010071433_scoped_backups_v04.sql` 与 `20261010125901_private_backup_functions_v04.sql`：受限定时备份能力、私有归档桶与记录，特权实现位于私有 schema。角色测试及真实备份/隔离恢复通过。
- 迁入 8 个领域、14 个节点、10 条关系、2 条路线；保持 ID、slug、标签和公开状态，作者为刘怀睿。
- `app_private.owner_emails` 仅授权用户指定邮箱。2026-10-10 核对已存在一个真实 Auth 账号；助手没有代设密码或绑定认证器。
- `tests/supabase-rls.sql` 已在远程运行通过，所有测试数据和测试用户均回滚。
- 历次 Advisor 和角色验收的最新状态见 `docs/STATUS.md`。

## 运行结构

`DATABASE_MODE=supabase` 开启真实云端适配。服务端通过 publishable key 和当前用户 JWT 调用 Supabase REST；不依赖 service-role key。公开 SSR 直接使用匿名云端 RPC，适合无本机监听端口的 Vercel 环境。

`universe_state()` 返回应用格式的状态；RLS 决定能看见什么。后台在隔离的临时内存数据库中复用业务校验，再通过 `mutate_universe(changes, expected_revision)` 原子提交差异。版本冲突返回 409，不自动覆盖新版本。

本地 Entry 对应云端 nodes。标签存 tags/node_tags，路线步骤存 roadmap_nodes，扩展字段存 metadata JSONB。领域、节点、关系等不使用巨型 JSON 表。

## 权限

- 管理员必须通过 Auth 校验，邮箱已确认，且与数据库中的单条白名单匹配；也保留 app_owners 显式 UUID 授权途径。JWT 的 session_id 必须仍在 auth.sessions 且未被网站撤销；已绑定 MFA 时必须具备 aal2。
- 白名单位于 app_private，无客户端修改权限。普通注册账号不能自助成为站长。
- 所有应用表启用 RLS。公开查询只返回 public + published，且整条祖先领域链公开的条目。
- 私有关系、关联步骤、标签和媒体均受同样约束；公开 SSR 始终按匿名权限读取。
- `read_node_by_slug` 只查询一个精确 slug，允许已发布的 unlisted，不提供私有或草稿读取。
- 图片和 PDF 位于私有 bucket；公开附件按公开节点引用授权，未列出文章的附件通过携带该文章 slug 的网站接口读取。私人附件只允许管理员读取。
- 密钥和集成凭据不得放入公开 settings 或 metadata。

权限设计参考 [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) 和 [函数权限](https://supabase.com/docs/guides/database/functions)。

## 迁移和备份

迁移前 SQLite 备份在 `data/backups/before-cloud-1791339863075.sqlite`，内容备份在 `data/backups/before-cloud.json`。本地原库保留。

`scripts/prepare-cloud-migration.mjs` 只生成导入 SQL，不自动执行；生成脚本拒绝向已有领域或节点的库覆盖导入。已接通的 blog2 不应再次执行该初始导入。

在新空项目上先按顺序执行迁移，再设置唯一管理员邮箱、迁入数据。本地迁移文件名已与 blog2 远程实际版本对齐；已有项目不要重复执行初始化或导入。部署不包含 SQL 自动执行。

0.4 完整 ZIP 包含知识数据、草稿、历史、回收站和图片/PDF；不包含密码、会话凭据或备份任务密钥。分块恢复和备份调度的实际部署状态见 `docs/STATUS.md`。真实 MFA 绑定与登录密码由用户自行输入；OAuth 仍未实现。

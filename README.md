# 知域 · Personal Knowledge Universe

刘怀睿的个人知识宇宙。当前源码版本 **0.4.0**：Astro + React 前台与 Knowledge Studio，支持本机 SQLite 或 Supabase 云端运行。数学、物理等只是可编辑的初始领域，不写死在页面里。生产版本与验收记录见 [状态卡](docs/STATUS.md)。

已上线：[网站首页](https://personal-knowledge-universe-seven.vercel.app) · [Knowledge Studio](https://personal-knowledge-universe-seven.vercel.app/studio)。详细操作见 [使用指南](docs/USER-GUIDE.md)。

## 打开与运行

需要 Node.js 24.5+（本次使用 24.21.0）、npm。

```sh
npm install
npm run dev
```

开发地址 [http://127.0.0.1:5173](http://127.0.0.1:5173)。生产预览：

```sh
npm run build
npm start
```

打开 [http://127.0.0.1:3001](http://127.0.0.1:3001)，后台为 [/studio](http://127.0.0.1:3001/studio)。使用动态服务，不能仅上传静态 HTML。

当前工作区的私有 `.env` 已指向用户创建的 **blog2**。初始内容仍标注为演示，不代表作者实际研究成果。原 SQLite 文件和迁移前备份均保留在 `data/`，云端更新不会反向同步旧 SQLite。

## 登录云端后台

当前已有管理员账号。打开工作室，用指定邮箱 `john.simth.star@gmail.com` 和自己的密码登录；忘记密码时使用「忘记密码？」。网站不开放管理员注册。真实密码只在浏览器或插件登录框输入，不需要发给开发助手。Supabase 邮件回调已由用户确认配置，详见 [部署说明](docs/DEPLOYMENT.md)。全新部署应由项目所有者在 Supabase 控制台创建已授权邮箱的账号。

只有数据库预先授权且已验证的管理员邮箱能管理知识。普通注册账号没有后台权限。没有默认密码。若邮件发送失败，可由项目所有者在 Supabase Authentication → Users 添加同一邮箱账号并设置密码，再登录；不要关闭整个站点的权限验证。

需要离线工作时，把 `DATABASE_MODE` 改为 `local`。本地模式第一次登录会让你设置独立密码，数据写入 `data/universe.sqlite`。

## 已可使用

- 创建任意领域、子领域，调整层级、排序、颜色和公开范围；页面、知识树、图谱、搜索自动更新。
- 六种初始领域模板及后台自定义模板；模板决定领域主页栏目。
- 创建笔记、概念、定理、书籍、论文、项目等节点，以及自定义类型和字段。
- 后台编辑 Markdown；阅读页支持公式、Mermaid、代码高亮、脚注、目录、双链和反向链接。
- 公开图谱支持探索；后台图谱可以移动节点、建立/修改/删除关系，并提供键盘可用的表单。
- 学习路线支持拖动排序、上下移动；学习状态与掌握程度分开，记录教材章节、习题、疑问、复习日期，并提供继续学习入口。
- 从文件或文件夹导入 Markdown，解析 YAML、标签和 WikiLinks；先分析预览，再导入。
- 同来源增量导入、持久文件夹领域映射、重命名识别、冲突差异预览；已发布笔记的修改进入独立草稿，保持线上内容。
- PNG、JPEG、WebP 图片上传、粘贴拖放，PDF 文献附件与 Obsidian 附件路径映射；阅读权限随引用内容检查。
- 全站快捷搜索，支持领域、类型、标签和难度过滤；博客、数字花园、资源和项目分别浏览。
- 作者设置、备份导出、SSR、RSS、Sitemap、404、手机布局和键盘交互。
- 自动保存、浏览器恢复副本、版本差异/恢复、回收站、包含图片的完整备份与恢复、Markdown ZIP 导出。
- 发布中心检查与批量发布、领域树整理、批量领域/标签操作、收藏与固定。
- 分栏 Markdown 编辑、双链补全、学术模板、公式编号引用与 LaTeX 复制、折叠证明/提示。
- 深色/浅色/暖纸阅读、字号宽度、概念预览、连续专题、领域首页编排、项目作品页、账号图谱布局。
- 全后台离开保护和恢复、完整私人草稿阅读预览、旧地址和别名、全站链接与附件检查。
- 首页模块与领域模板配置；日期、选项、关联节点和 Markdown 自定义字段。
- BibTeX/RIS 导入、文献引用反查、PDF 页码链接；符号约定、常用宏、定理假设和多种证明。
- 手机灵感收件箱、私人搜索、今日复习、习题历史、阅读位置、打印和图片放大。
- 分块恢复、私有云备份、运行状态、设备会话撤销和身份验证器 MFA。真实部署状态见状态卡。

「未列出」笔记可凭完整链接阅读，不出现在公开列表、搜索或图谱中。其图片随具体文章链接授权；私有和草稿内容、学习记录、历史及内部导入字段不公开。

## Obsidian 使用方式

在工作室「导入与备份」选择 Markdown 文件或 Vault 中需要分享的文件夹，设置固定的来源名称和目标领域。预览后选择导入；以后再次选择同一来源和路径即可更新。目录只是来源路径，不会自动把每个文件夹变成学科。

也可以在导入页下载原生 Obsidian 插件，安装到 Vault 的 `.obsidian/plugins/knowledge-universe/`。它支持带预览的推送与拉取、稳定标识、附件与双端冲突检查，操作由命令显式触发。新内容先成为私有草稿，检查后再发布。图片和笔记分开保存，导入失败留下的未引用图片可在媒体列表中清理。插件尚未在用户的真实 Vault 内安装验收，详见使用指南。

## 配置与权限

从 `.env.example` 配置：
- `DATABASE_MODE=local|supabase`
- `SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`、`SUPABASE_OWNER_EMAIL`
- `PUBLIC_SITE_URL`、`COOKIE_SECURE`、`PORT`

本机如果需要代理，可配置 `HTTPS_PROXY` 和 `NO_PROXY`；启动脚本已支持 Node 代理。**云端部署不复制本机代理变量**。不需要 service-role 密钥。

云端使用 Auth 验证、HttpOnly Cookie 和 Postgres RLS。一次修改经事务提交，并检查数据版本，避免多个窗口相互覆盖。所有公开查询按匿名权限执行，即使浏览者正好是已登录的管理员也不会把私有数据渲染进公开网页。

## 验证与部署

```sh
npm test
npm run build
npm run test:e2e
```

浏览器测试直接验证已构建的生产页面，使用独立 SQLite 数据库，需要 5173 端口空闲；请先运行构建。测试结果不写进 blog2。本机使用 Chrome，CI 使用 Chromium。远程权限检查脚本 `tests/supabase-rls.sql` 和 `tests/supabase-v03.sql` 在事务内创建测试数据并全部回滚。

Vercel 配置、入口和部署步骤见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。当前是否已经上线，以 [docs/STATUS.md](docs/STATUS.md) 的最新证据为准。

## 仍待后续扩展

OAuth、后台无人值守实时 Vault 同步、大规模多级 Atlas、语义搜索及交互项目沙盒仍待扩展。当前采用公开摘要目录、按需正文、分页搜索和限量图谱；尚未完成大规模压力测试。完整备份在线恢复的知识数据上限为 64 MB，ZIP 上限 100 MB，历史最多保留 60 个版本。MFA 需要站长在后台自行绑定身份验证器；助手不会代替用户保存密钥或更改真实密码。

目录：`apps/web` 前台，`apps/studio` 后台，`packages` 共享组件，`server` 数据验证与 API，`supabase` 数据结构和权限，`tests` 验证，`docs` 状态与部署说明。

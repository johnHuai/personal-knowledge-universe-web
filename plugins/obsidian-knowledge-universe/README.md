# Knowledge Universe Obsidian 插件

将 `knowledge-universe` 文件夹放在知识库 `.obsidian/plugins/` 中，在第三方插件设置启用。配置网站 HTTPS 地址、与网页一致的知识库名称，登录管理员并加载默认领域。

0.4.1 修复 0.4.0 的「加载失败」：发布包现在把同步模块合并到 `main.js`，无需运行时加载本地模块。更新时先关闭插件，将 ZIP 内 `knowledge-universe` 文件夹中的文件覆盖到原插件目录，保留原有 `data.json`（连接设置与同步记录）；重启 Obsidian 后启用。不要多嵌套一层文件夹，`manifest.json` 必须直接位于 `.obsidian/plugins/knowledge-universe/`。最低要求 Obsidian 1.5.0。

命令面板提供当前笔记/文件夹推送和网站拉取。所有操作先预览，冲突默认跳过，需要手动采用目标版本。推送只创建网站草稿，发布在 Knowledge Studio 完成。插件通过 `universe_id` 识别重命名；不要复制同一个标识到不同笔记。

每批最多 100 篇、3 MB 文本、50 个附件，PNG/JPEG/WebP/PDF 单个最多 3 MB。文件夹映射在网站导入页保存。首次连接没有共同同步记录时，同名本地笔记需人工检查。拉取只针对同一知识库来源，附件保存至 `Knowledge Universe Assets/`。不自动监视、删除或发布笔记。

0.4 提供待同步列表、上次同步时间、逐文件日志、失败重试和忽略规则。PDF 页码、DOI、作者、别名、多证明和自定义元数据支持往返保留；已绑定身份验证器的管理员登录时需输入验证码。使用隔离样本验证了实际插件与导入接口，尚未在用户真实 Vault 内验收。

密码及 Supabase 会话仅存在运行内存，重启需要重新登录；`data.json` 只保存站点、邮箱、路径和同步指纹。修改网站地址会断开当前会话。断开按钮撤销本插件会话，不影响网站浏览器登录。

使用 Obsidian 官方 [requestUrl](https://docs.obsidian.md/Reference/TypeScript%20API/requestUrl) 原生网络接口、Vault/FileManager API，不改变网站浏览器跨域策略。

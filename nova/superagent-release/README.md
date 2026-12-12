# Nova Super Agent 内网迁移

目标宿主为 DeepSeek Harness 0.2.1-rc.5，Bundle 为 @nova-cbb/dsh-superagent-intranet@0.2.0-rc.5.1，构建工具为 pnpm 10.34.6。旧 apps/nova-superagent 是 alpha.2 实现。现有 alpha.2 桌面不会自动启用 rc.5 Bundle。切换前保留原 Profile、状态目录和部署制品；此包没有旧数据库迁移程序。

## 把源码合入内网仓库

ZIP 中“仓库根目录”的内容按相对路径合入内网仓库。“桌面接入.patch”包含已有文件的改动，基线为本地 cdb3d97b64。先在目标仓库执行 git apply --check <补丁路径>，通过后执行 git apply <补丁路径>。若内网 rc.5 桌面封装已有差异，对照补丁逐处合入开发加载、桌面打包、依赖闭包、受管 Profile 升级及对应测试。核对新文件 apps/desktop/src/nova-superagent-release.ts 已复制。已经使用本次更新的本地 E 盘仓库可直接构建，无需再打补丁。

## 发布依赖

在 Windows 上解压 ZIP，在解压根目录运行以下 PowerShell。将示例替换为内部 hosted 仓库实际地址。查询和发布均需该仓库相应权限。先检查已有版本和内容，再导入缺少的版本；如有冲突脚本会停下。导入使用 nova-import 标签。消费端可以指向包含此 hosted 仓库的内网 group；检查用户 .npmrc 中各 scope 也指向内网。

~~~powershell
$registry = 'https://npm.example.internal/repository/npm-hosted/'
npm login --registry=$registry
.\发布到内网源.ps1 -Registry $registry
.\发布到内网源.ps1 -Registry $registry -Publish
~~~

packages.json 给出 288 个插件锁文件依赖、pnpm 和预编译业务包，共 290 个 tarball 的校验值。插件及其开发、构建依赖随附；整套桌面宿主依赖、Node、Electron、VS 和 SDK 沿用原内网构建环境。

## 修改插件与构建桌面

从仓库根目录运行以下命令。独立工作区使用插件自己的锁文件。内网若已安装 pnpm 10.34.6，可直接从第二行开始。修改后向内网发布时给业务包递增版本，并同步安装脚本的版本号。

~~~powershell
npm install -g pnpm@10.34.6 --registry=$registry
pnpm --version
pnpm --dir apps/nova-superagent-intranet install --frozen-lockfile --registry $registry
pnpm --dir apps/nova-superagent-intranet run typecheck
pnpm --dir apps/nova-superagent-intranet run build
pnpm --dir apps/nova-superagent-intranet pack
pnpm --dir apps/desktop run package:win:x64:dir
pnpm --dir apps/desktop run package:win:x64:unsigned
~~~

最后两步在已准备完整宿主依赖及 Electron 离线缓存的 Windows rc.5 构建机上执行。桌面打包脚本读取实际 CLI 版本，只有 0.2.1-rc.5 会打入此 Bundle。员工安装这样构建的桌面后，受管 Profile 自动加入插件。按部署设置 NOVA_HUB_API_URL、NOVA_HUB_TOKEN、NOVA_SUPERAGENT_REPOSITORY、NOVA_SUPERAGENT_PORTAL_URL 和可写的 NOVA_SUPERAGENT_STATE_DIR。项目工作台 URL 指向服务端登录网关。

## 启用项目服务

在已安装 rc.5 的服务器上，通过 Web Profile 安装同一版本业务包。Windows 可使用 apps/nova-superagent-intranet/examples/安装或升级.ps1，并传入 -Dsh、-Registry、-Profile web。Linux 使用配置了内网 npm 源的 dsh plugin --profile web add @nova-cbb/dsh-superagent-intranet@0.2.0-rc.5.1。保留原有内网模型配置。

将 examples/nova.profile.patch.yml 中的配置合入服务器 Profile，再将 center.profile.fragment.yml 合入同一条目的 config.nova。按实际项目替换 GitLab、Jira、Wiki、Hub、成员、审批人、团队模板及允许执行的动作。令牌由服务进程环境注入。每个权限范围使用独立 DSH_HOME、stateDir、服务账号、端口与网关。用 examples/project.nginx.conf 对接单位登录服务，由网关设置身份并传递代理令牌。外部平台回调按配置提供来源验证。员工桌面无需保存服务器平台令牌。

先启动服务器 Web Profile，在 GitLab 测试项目的 Issue 评论中填写“@nova 汇总这张工单的验收条件”。登录项目工作台，确认新建工作单、任务报告与回写审批，再按“05-逐功能操作与验收.md”逐项联调。使用流程见“02-用户使用说明.md”。

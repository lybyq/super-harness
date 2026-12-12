# Nova Super Agent 企业版

适用于 Harness 0.2.1-rc.5，插件版本 0.2.0-rc.5.2，开发与打包使用 pnpm 10.34.6。此独立工程使用自己的 pnpm-lock.yaml；从该目录执行 pnpm install --frozen-lockfile --registry <内网源>、pnpm run typecheck、pnpm run build 和 pnpm pack。安装到服务端的示例见 examples/安装或升级.ps1。完整发布步骤在仓库的 nova/superagent-release/README.md。

桌面默认入口在 rc.5 受管 Profile 中开启。部署通过 NOVA_HUB_API_URL、NOVA_SUPERAGENT_REPOSITORY、NOVA_SUPERAGENT_PORTAL_URL、NOVA_SUPERAGENT_STATE_DIR 指定 Hub、项目、共享工作台和本机状态目录。服务端在自己的 Profile 配置独立 stateDir、来源、账号、SSO 和审批权限，参见 examples。旧 alpha.2 插件和 rc.5 版分别使用独立状态目录。

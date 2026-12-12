# Nova 研发工作台内网接入

[English](README.md) | 中文

## 1. 放置源码与制品

桌面 Bundle 为 @nova-cbb/dsh-dev-workbench@1.0.1。源码和独立锁文件位于 apps/nova-dev-workbench，使用 pnpm 10.34.6 和 DSH 0.2.1-rc.5。需要执行阶段角色派单时，由单独部署的 @nova-cbb/dsh-superagent-intranet@0.2.0-rc.5.2 或已有兼容入口接收。第三方依赖沿用前一次内网依赖包。

将 apps/nova-dev-workbench 复制到内网仓库，或作为单独工程维护。如果根工作区使用 apps/*，在 pnpm-workspace.yaml 加入 !apps/nova-dev-workbench，使该目录使用独立锁文件。将工作台 tgz 发布到 hosted registry。在 AI Hub 按你们已有的 DSH Bundle 发布流程登记该包及精确版本，再安装到桌面 Profile。Bundle 启用后会注册左侧入口。

~~~powershell
$registry = 'https://npm.example.internal/repository/npm-hosted/'
npm login --registry=$registry
.\发布到内网源.ps1 -Registry $registry
.\发布到内网源.ps1 -Registry $registry -Publish
~~~

在 AI Hub 通过现有 DSH Bundle 能力发布流程登记。也可以通过桌面插件管理器或已安装的 Nova CLI 直接安装。

~~~powershell
pnpm --dir apps/nova-dev-workbench install --frozen-lockfile --registry $registry
pnpm --dir apps/nova-dev-workbench run typecheck
pnpm --dir apps/nova-dev-workbench test
pnpm --dir apps/nova-dev-workbench run build
dsh plugin --profile desktop add @nova-cbb/dsh-dev-workbench@1.0.1 --registry=$registry
~~~
## 2. 接入真实 AI Hub

在 Hub 安装 @nova-cbb/dsh-dev-workbench。用 apps/nova-dev-workbench/examples/mount-hub.ts 将 /api/nova-dev-workbench 的 GET 和 POST 挂入 Hub。Node 使用 22.19 或 24 以上版本，按现有框架把 HTTP 请求转成 Web Request、把 Response 的状态、头和正文原样返回。请求版本头是 X-Nova-Workbench-Version: 1。若部署有全局 /api/v1 前缀，桌面环境变量填写最终地址。生产使用独占可写的 SQLite 路径和单 Hub 服务进程，备份时使用 SQLite backup 或停止服务后备份。SQLite 保存研发运行记录，角色、场景、团队和权限仍按现有 Hub 方式存储。

| Hub 接口 | 内网实现 |
|---|---|
| access | 从现有 SSO、个人令牌或受信任的身份兑换机制取得用户名及项目范围。configure 是配置权限，develop 可发起与提交实现，approve 可确认规格与结束交付，review 可独立评审。 |
| catalog / capabilities | 从真实 Hub 目录投影。角色用实际角色 ID，revision 用服务端单调修订号，runtimeVersion 用 DSH resolve 识别的已发布版本。场景映射为 feature、fix 或 review。团队按已有角色标识绑定规格、实现和评审阶段。普通用户只得到有权使用的配置。 |
| save | 按 kind 调用原有新增、修改、版本发布和停用逻辑。以 entry.revision 做事务内的条件更新，冲突抛 Fault('conflict', 409)。事务内复验引用及配置授权。保持未在桌面表单展示的配置字段，忽略客户端回传的 runtimeVersion，由 Hub 生成真实发布版本。 |
| project | 从服务端按项目 ID 取固定 GitLab API、项目数字 ID、目标分支、必需任务名和只读凭据。示例要求来源和目标是同一项目，流水线的 SHA 匹配 MR 源提交。 |
| projectCenter | 返回该项目的 Super Agent /nova-center HTTPS 地址和独立代理令牌。服务间入口保留现有来源和成员校验，网关覆盖并清理外部用户传入的身份头。 |

本地可见的 Nova Hub 代码使用 NestJS、RolesService、Prisma Role/RoleVersion。可把已发布版本与 rowVersion 用于 catalog，把已有角色草稿、联合校验和发布事务用于 save。内网扩展的场景、团队字段由你们实际仓储映射。本地旧 Hub 的共享 Bearer 无法区分管理员、实现人和评审人，工作台应接内网已有个人身份和项目权限。

部署 Super Agent Web Profile，并在项目配置启用 center 和 applyRoles。令牌和成员用项目工作台现有配置。Hub 端发出的每次派单携带稳定请求 ID 和角色发布版本，返回同一工作单触发记录。配置 TLS 企业 CA 时使用现有受信证书链或 NODE_EXTRA_CA_CERTS。

桌面启动时向 Host 注入 NOVA_DEV_WORKBENCH_URL 与 NOVA_DEV_WORKBENCH_USER_TOKEN。内网若已有登录桥接，可以在 apps/nova-dev-workbench/src/host.ts 将环境读取接到当前用户凭据服务，保证令牌按用户隔离。桌面渲染器只调用本机 Host 的认证接口，Hub 和项目平台的服务凭据部署在服务器。

## 3. 团队配置和员工操作

~~~mermaid
flowchart LR
  D[桌面研发工作台] --> H[AI Hub 角色、场景与团队]
  D --> R[服务端研发工作单]
  R --> S[Super Agent 阶段派单]
  R --> G[GitLab 规格、CI 和 MR]
  H --> S
~~~

1. 在桌面左栏打开“研发工作台”。进入“角色”，按组织分工选择已发布的 Skill、MCP、Plugin 能力。把 examples/skills 中的规格、TDD、评审 Skill 经现有 Hub 流程发布，按需加入角色或复用你们已有版本。
2. 建立“功能开发”“缺陷修复”“MR 评审”三类场景并保存到 Hub。在“团队”选对应场景，绑定规格、实现、评审角色。研发工作台按这些绑定逐阶段派单。
3. 从“研发工作单”选项目与团队，填写 Jira 编号和标题。已有 MR 的评审场景还要填写 MR IID。你们已有 Jira/GitLab 接单入口可以在完成身份、项目和场景匹配后调用同一 start 请求，使用稳定 UUID 避免重复建单。
4. 功能开发先派给规格角色。将 OpenSpec proposal.md、design.md、tasks.md 和 specs/<能力>/spec.md 提交到仓库。填写规格提交 SHA 与 Delta 中的 Scenario 标题，由有权限的负责人确认。规格阶段会读取 GitLab 文件，备案完成后才可提交实现。
5. 实现角色先提交能因预期行为失败的回归测试，修复后提交绿灯。登记 MR IID、失败 Job、成功 Job 和逐场景的测试映射。服务端检查红灯提交属于绿灯提交的历史、绿色任务来自当前 MR 流水线，并比对已确认规格的文件内容。回归失败原因和用例对应关系由评审人核对。
6. 评审角色可查看独立派单，评审人录入结论时服务端读取最新 MR 和必需 CI。新增提交需退回后验证。维护者用原 GitLab 规则合并，最后在工作台核验合并提交。OpenSpec 归档按业务仓库既有约定随合并或后续 MR 完成。
7. 配置保存遇到并发修改，刷新后重新编辑；派单结果未知时由原派单人使用“核对或重试原派单”。历史保留身份、阶段、时间和发出的派单链接。工作台取消只结束研发记录，已启动的 Super Agent 任务需在项目工作台按实际任务状态处理。

本地桌面仓库仍使用 alpha.2 基线。实测覆盖 rc.5 Bundle 的类型与构建、研发状态持久化、Hub 角色权限、OpenSpec/CI/MR 证据比较、派单重试及受管 Profile 打包接入。内网 Hub 私有授权与字段以及真实 GitLab Runner 由目标环境验证。

# Nova development workbench deployment

English | [中文](README.zh.md)

## 1. Place source and artifacts

The desktop Bundle is @nova-cbb/dsh-dev-workbench@1.0.1. Its source and lockfile live in apps/nova-dev-workbench and use pnpm 10.34.6 and DSH 0.2.1-rc.5. The separate Super Agent service can dispatch roles when that deployment uses @nova-cbb/dsh-superagent-intranet@0.2.0-rc.5.2 or a compatible adapter. The earlier dependency archive provides the third-party packages.

Copy the apps/nova-dev-workbench directory to your intranet repository or its own checkout. If the monorepo uses apps/* as a workspace pattern, exclude !apps/nova-dev-workbench so pnpm uses the separate lockfile. Publish the workbench tarball to your hosted registry. In AI Hub, use the existing DSH Bundle capability publisher to register the package at its exact version, then install it in the desktop profile. The profile loads the sidebar registration when the Bundle is active.

~~~powershell
$registry = 'https://npm.example.internal/repository/npm-hosted/'
npm login --registry=$registry
.\发布到内网源.ps1 -Registry $registry
.\发布到内网源.ps1 -Registry $registry -Publish
~~~

In the intranet, register the package in AI Hub as a DSH Bundle capability. For direct installation, use the Desktop plugin manager or the installed Nova CLI.

~~~powershell
pnpm --dir apps/nova-dev-workbench install --frozen-lockfile --registry $registry
pnpm --dir apps/nova-dev-workbench run typecheck
pnpm --dir apps/nova-dev-workbench test
pnpm --dir apps/nova-dev-workbench run build
dsh plugin --profile desktop add @nova-cbb/dsh-dev-workbench@1.0.1 --registry=$registry
~~~
## 2. Connect AI Hub

Install @nova-cbb/dsh-dev-workbench in Hub. Use apps/nova-dev-workbench/examples/mount-hub.ts to mount GET and POST at /api/nova-dev-workbench. Use Node 22.19 or 24 and later. Convert the framework request to a Web Request and forward the Response status, headers, and body. The request version header is X-Nova-Workbench-Version: 1. If the framework adds /api/v1, configure the final URL in Desktop. Use a writable SQLite file and one service process. Back up via SQLite backup or stop the service before copying the file. The database records workbench runs. The existing Hub repositories retain their configurations and permissions.

| Hub method | Intranet implementation |
|---|---|
| access | Resolve the user and project scope from existing SSO, a personal token, or trusted credential exchange. configure authorizes catalog changes, develop starts and submits, approve confirms specs and deliveries, and review records independent review. |
| catalog / capabilities | Project the existing catalog. Use the real role ID, a monotonic revision, and the published runtimeVersion recognized by DSH resolve. Map scenarios to feature, fix, or review. Assign existing roles to team phases. Return only configurations the user may access. |
| save | Invoke the existing repository to add, edit, publish, or withdraw entries by kind. Compare entry.revision within the write transaction. Report conflicting revisions with Fault('conflict', 409). Check permission and references again in that transaction. Preserve fields the desktop form omits. Derive runtimeVersion on the server. |
| project | Look up the configured GitLab API, numeric project ID, target branch, required jobs, and read-only credential. This integration checks same-project MRs with the pipeline on the MR source commit. |
| projectCenter | Return the project's HTTPS /nova-center URL and dedicated proxy credential. Keep the existing origin and membership checks. Strip caller-supplied identity headers at the public gateway. |

The local Nova Hub uses NestJS, RolesService, and Prisma Role/RoleVersion. Use rowVersion and the published role version for catalog, and use the existing draft, validation, and publication transactions for save. Map scenario and team fields to the deployed intranet repositories. The old shared Hub bearer token cannot identify individual implementers and reviewers. Use individual identity and project authorization.

Enable center and applyRoles on the Super Agent Web Profile. Configure the project center credential and members. Dispatch uses a stable request ID and the published role version. Configure TLS trust with the enterprise CA or NODE_EXTRA_CA_CERTS.

Set NOVA_DEV_WORKBENCH_URL and NOVA_DEV_WORKBENCH_USER_TOKEN for the Desktop Host. If a desktop sign-in bridge already exists, replace environment token lookup in apps/nova-dev-workbench/src/host.ts with its current-user credential lookup. The client calls its authenticated local Host. Hub and project service credentials stay on the server.

## 3. Configure teams and run delivery

~~~mermaid
flowchart LR
  D[桌面研发工作台] --> H[AI Hub 角色、场景与团队]
  D --> R[服务端研发工作单]
  R --> S[Super Agent 阶段派单]
  R --> G[GitLab 规格、CI 和 MR]
  H --> S
~~~

1. Open the workbench sidebar. In Roles, compose published Skills, MCP servers, and plugins. Publish or reuse the spec, TDD, and review Skills in examples/skills through the existing Hub workflow.
2. Create scenarios for feature development, bug fixes, and MR review. Bind the appropriate roles in each team. The workbench dispatches roles by phase.
3. In Development runs, choose the project and team and enter a Jira ID and title. Enter the MR IID for review of existing work. An existing Jira or GitLab intake may call start after resolving the identity, project, and scenario. Supply a stable UUID for deduplication.
4. Dispatch the specification role for feature work. Commit the OpenSpec proposal, design, tasks, and delta specification. An authorized owner enters the spec commit and scenario headings for approval. The service checks files in GitLab before implementation submission.
5. Commit a regression test that fails for the expected reason, then implement the behavior. Register the MR IID, failing and passing CI jobs, and scenario-to-test mapping. The service checks Git ancestry, checks the green jobs on the MR pipeline, and compares approved files. The reviewer checks whether the failure and mapping establish the claimed behavior.
6. Dispatch the review role as needed. Review checks the latest MR and required CI. Return the run for verification if the head changes. Merge under project GitLab settings and confirm the merge commit in the workbench. Archive OpenSpec according to repository practice in the merge or a follow-up MR.
7. Refresh and edit against the latest configuration if a concurrent update conflicts. The original dispatcher can retry an unknown outcome with the same request. History keeps the actor, phase, timestamp, and dispatch link. Cancellation ends the run record. Manage already-started Super Agent work in the project center.

The local Desktop repository has an alpha.2 base. Local checks cover rc.5 Bundle types and build, run persistence, permissions, evidence checks, retry, and managed profile assembly. Verify the intranet Hub mappings, actual GitLab Runner, and Windows installer in the target environment.

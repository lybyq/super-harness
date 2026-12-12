---
description: 提供规格、测试、评审和交付证据的桌面工作台与 Hub 服务。
kind: package-readme
---

# Nova 研发工作台

[English](README.md) | 中文

## 概要

工作台在 rc.5 桌面提供侧栏页面，按服务器授权读写 AI Hub 的角色、场景和团队配置。Hub 服务记录研发进度、核验 GitLab 证据，并通过已有 Super Agent 项目工作台派发阶段角色。

## 接入

参见源码仓库的[内网接入指南](../../nova/dev-workflow/README.zh.md)。独立制品导出桌面 Host、Client、Hub 请求处理器和 Super Agent 适配器。

## 单服务器名单模式

在服务端用 [mount-intranet.ts](examples/mount-intranet.ts) 挂载同一接口。将现有名单和项目清单分别映射到 members 和 projects，每次请求只返回两者授权交集。使用稳定且唯一的项目键，Super Agent 的 center.members 包含对应 GitLab 用户名。角色发布版本由 Hub 返回。桌面与服务端配套升级。

每人分配独立的随机令牌（至少 32 个可打印 ASCII 字符，无空白），桌面用 NOVA_DEV_WORKBENCH_USER_TOKEN 传入。服务端 personalTokenDigest 为该令牌的 SHA-256 小写十六进制摘要。proxyToken 和 readOnlyGitLabToken 由服务器凭据库提供。接入登录时传入 authenticate，验证登录后返回 source（gitlab 或 jira）和 user。此时停用名单令牌验证，审计与派单仍使用映射后的 GitLab 用户名。

~~~ts
const settings = {
  members: async () => [{
    gitlab: { user: 'lin' }, jira: { user: 'lin.jira' },
    tokenSha256: personalTokenDigest,
    projects: [{ id: 'orders', develop: true, review: false, approve: false }],
  }],
  projects: async () => [{
    id: 'orders', name: 'Orders',
    center: 'https://orders.example.internal/nova-center', proxyToken,
    git: {
      gitlabApi: 'https://git.example.internal/api/v4', gitlabProject: 105,
      token: readOnlyGitLabToken, branch: 'main', requiredJobs: ['unit'],
      profile: 'orders@3', junit: true,
    },
  }],
}
~~~

## 交付与验收

功能开发按 OpenSpec 规格、测试驱动实现、独立评审、合并核验推进。缺陷修复从实现开始，已有 MR 从评审开始。工作台从指定提交读取单个能力的全部 Scenario 标题，确认时重新核对。项目负责运行 OpenSpec CLI。派单引用 profile 并携带角色与场景说明、验收条件和退回原因。按需在 Hub 发布并绑定 examples/skills 中的实践，外部工具由内网管理。

启用 junit 时，GitLab 红灯流水线须有至少一个同名失败用例，当前 MR 流水线中每个映射名称须唯一且成功。默认核对 Job，评审人核对失败原因和用例对应关系。名单模式下由 MR 作者及实现提交人以外的用户评审。派单结果未知时由原操作人核对并重试，取消工作单后另行确认远端状态。

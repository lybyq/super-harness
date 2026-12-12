---
description: Desktop workbench and Hub service for specification, testing, review, and delivery evidence.
kind: package-readme
---

# Nova development workbench

English | [中文](README.zh.md)

## Summary

The workbench contributes a sidebar page to the rc.5 desktop. It reads and writes AI Hub role, scenario, and team configurations with server-side authorization. The Hub service records workflow progress, validates GitLab evidence, and dispatches the selected role through the existing Super Agent project workbench.

## Integration

See the [intranet guide](../../nova/dev-workflow/README.md) in the source repository. The standalone package exports the desktop Host, its Client, the Hub request handler, and the Super Agent bridge.

## Single-server roster

Mount the same endpoint using [mount-intranet.ts](examples/mount-intranet.ts). Map the server roster and project list to members and projects. Each request sees their authorized intersection. Use a unique, stable project key and include the GitLab username in Super Agent center.members. The Hub supplies the published role version. Upgrade the desktop and service together.

Issue each user an independent random token of at least 32 printable ASCII characters without whitespace. Set NOVA_DEV_WORKBENCH_USER_TOKEN on the desktop. Store its lowercase hexadecimal SHA-256 digest as personalTokenDigest on the server. Read proxyToken and readOnlyGitLabToken from the server credential store. For login integration, provide authenticate to verify the session and return source (gitlab or jira) and user. This disables roster token authentication and keeps the mapped GitLab username for audit and dispatch.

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

## Delivery and acceptance

Features progress through OpenSpec approval, test-driven implementation, independent review and merge verification. Fixes begin with implementation and existing MRs begin with review. The workbench reads all Scenario titles for one capability at the selected commit and rechecks them on approval. The project runs the OpenSpec CLI. Dispatch includes the profile reference, role and scenario instructions, acceptance criteria and return feedback. Publish and bind the practices in examples/skills through the Hub as needed. The intranet manages external tools.

With junit enabled, at least one mapped test must fail in the red pipeline and every mapped name must uniquely pass in the current MR pipeline. By default the service checks jobs and reviewers verify failure causes and test mappings. In roster mode, review requires someone other than the MR author and implementation submitter. The original sender reconciles and retries uncertain dispatches. Check remote work separately after cancellation.

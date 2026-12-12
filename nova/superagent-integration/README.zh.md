# Nova Super-agent 接线实验

[English](README.md) | 中文

## 概要

让原样官方领域 Engine 实际连接 Nova 角色执行、Agent Teams、工具范围限制和真实 Harness Loop。本目录是使用内存意图队列和脚本模型响应的测试接线实验，不是已经安装的任务控制插件。

## 目录

- [运行实验](#run-the-lab)
- [阅读代码](#read-the-code)
- [生产落地](#production-work)
- [开发备注](#dev-note)

## Run the lab

在仓库根目录运行联合接线用例：

```powershell
node node_modules/vitest/vitest.mjs run apps/nova-enterprise/tests/superagent-integration.spec.ts --maxWorkers=1 --no-file-parallelism
```

检查隔离的领域与桥接编译程序：

```powershell
node node_modules/typescript/bin/tsc -p nova/superagent-integration/tsconfig.json
```

独立编译程序保留上游的编译选项，不修改仓库编译配置。它检查领域核心和桥接模块；Vitest 运行真实角色与 Loop 联合用例，不代表仓库全量类型检查。实验无需 API Key，不修改已有生产源码、Profile 或用户凭据。

## Read the code

先看 [effect-bridge.ts](src/effect-bridge.ts)、[联合用例](../../apps/nova-enterprise/tests/superagent-integration.spec.ts)和[上游锁定清单](upstream.lock.json)。完整核心位于 [third-party/superagent-core](third-party/superagent-core/index.ts)；原始文件附 MIT 许可和内容哈希。

Engine 同步登记 start/deliver/stop 意图，drain 再异步调用 Nova。首次请求来自 ticket.origin，后续输入使用 undelivered。角色职责已注入不等于模型已经执行。测试检查真实请求、日志和工具拒绝。脚本模型响应、内存凭据、可信测试计划及内存领域库仅在本夹具中替代外部依赖。

## Production work

从现有路由提取共享可信角色执行，实现同事务的持久 Store/Effects 与执行关联，恢复并去重 Session 消息，在 Host 强制授权和候选审阅，再增加真实插件/Profile/API 组合，最后接外部 Source 和回执。当前测试不证明崩溃恢复、真实 Hub 授权、真实模型行为、外部回执、后台作业停止或最终离线桌面兼容。不能把内存桥接直接挂成生产调度器。

## Dev Note

上游版本由 upstream.lock.json 固定。实验没有应用 bin、Profile 激活或独立 Agent Loop。产品仍通过具名 dsh Profile 部署，并补齐仓库要求的真实组合、快照及制品验证。

/** Phase-specific AIDD instructions for the existing /nova-center task field. */
import type { Entry, Run } from './protocol.ts'
import { Fault } from './transport.ts'

const directives = {
  spec: 'SDD · OpenSpec：核对需求、现有规格和仓库约束。提交 proposal.md、design.md、tasks.md 和 specs/<capability>/spec.md。逐条写出 Scenario、WHEN、THEN，运行项目的 OpenSpec 严格校验。交回变更目录、能力、提交 SHA、场景清单和未决问题，等待人工确认。',
  implement: 'TDD · Superpowers：按场景先写最小回归测试，运行并确认因目标行为缺失而失败。保留红灯提交与 Job，再最小实现、验证绿灯、重构并复测。交回 MR、当前 SHA、失败原因、红灯 Job、每个场景对应的测试名与绿灯 Job。环境错误不能充当红灯。',
  review: '独立评审 · gstack：只读检查 MR 差异、规格覆盖、回归和失败恢复。在授权环境从真实入口复验关键路径，报告复现步骤、证据、风险和未验证项。禁止修改、批准或合并 MR，交由独立评审人决定。',
}

/**
 * @param run Persisted scenario, scope and evidence.
 * @param role Published role matching the original revision.
 * @returns Complete instructions that fit the remote input limit.
 */
export function assignment(run: Run, role: Extract<Entry, { kind: 'role' }>) {
  const { phase, binding, artifact } = run
  if (phase !== 'spec' && phase !== 'implement' && phase !== 'review') throw new Fault('conflict', 409)
  const returned = run.history.findLast(entry => entry.op === 'reopen')
  const task = [
    'Nova AIDD · ' + run.id + ' · ' + phase,
    '项目 ' + run.project + ' · 基线 ' + run.base,
    binding && 'GitLab #' + binding.gitlabProject + ' · ' + binding.branch,
    binding?.profile && '系统画像 ' + binding.profile,
    '需求 ' + run.issue + ' · ' + run.title,
    '团队 ' + run.team.name + ' · 场景 ' + run.scenario.name + ' r' + run.scenario.revision,
    '角色 ' + role.name + ' · ' + role.instructions,
    role.capabilities.length && '所需能力 ' + role.capabilities.join(', '),
    run.scenario.instructions,
    returned && '上次退回原因 ' + returned.note,
    run.mr && 'MR !' + run.mr + (run.head ? ' @ ' + run.head : ''),
    artifact && (phase === 'spec' ? '待修订规格 ' : '已确认规格 ') +
      'openspec/changes/' + artifact.change + '/specs/' + artifact.capability + '/spec.md @ ' + artifact.commit,
    artifact?.acceptance.join('\n'),
    run.red && '红灯 #' + run.red.job + ' · ' + run.red.reason,
    run.coverage?.map(row => row.scenario + ' → ' + row.test + ' #' + row.job).join('\n'),
    binding?.junit && '使用 GitLab JUnit 报告中的精确测试名。',
    directives[phase],
    '仅执行当前阶段。缺少能力、权限或证据时报告阻塞。完成后返回可复验证据，等待工作台验收。',
  ].filter(Boolean).join('\n')
  if (task.length > 8000) throw new Fault('task_too_long', 422)
  return task
}

/** 官方领域端口到异步 Nova 执行步骤的接线验证；内存队列只用于实验，不能承载常驻生产任务。 */
import { latestAssignment } from '../third-party/superagent-core/index.ts'
import type { Assignment, EngineForExecutor, Executor, Repositories, Ticket } from '../third-party/superagent-core/index.ts'

/** 已由 Host 实现的执行操作；正式落地时由共享角色执行服务提供。 */
export interface NovaWorkerPort {
  /** @param ticket 当前工作单。 @param assignment 当前执行尝试。 @returns 角色准备完成；尚未投递单角色模型任务。 */
  prepare(ticket: Ticket, assignment: Assignment): Promise<void>
  /** @param ticket 含等待输入的工作单。 @param assignment 当前尝试。 @returns 已被真实会话接纳的输入 ID；不表示模型已经读到。 */
  deliver(ticket: Ticket, assignment: Assignment): Promise<string[]>
  /** @param ticket 已停止或被替换的工作单。 @param assignment 被停止的尝试。 @param reason 停止原因。 @returns 成员和后台已排空；失败必须拒绝。 */
  stop(ticket: Ticket, assignment: Assignment, reason: string): Promise<void>
}

type Intent = { kind: 'start' | 'deliver' | 'stop'; ticketId: string; assignmentId: string; reason?: string }

function assertNever(value: never): never { throw new Error(`未知执行意图：${String(value)}`) }

/** 一次失败的原始原因留在调用者手中，不能因领域内记录 failed 就假装执行成功。 */
export interface ExecutionFailure {
  readonly kind: Intent['kind']
  readonly ticketId: string
  readonly assignmentId: string
  readonly cause: unknown
}

/**
 * 三个同步领域端口仅登记意图，显式 drain 才异步调用 Nova；旧尝试不能继续投递。
 * 此类验证接线与顺序，不实现持久 Effects、重启恢复、自动重试或企业身份校验。
 */
export class EffectBridge implements Executor {
  private readonly queue = new Map<string, Intent>()
  private draining: Promise<ExecutionFailure[]> | undefined

  /** @param repo 领域状态读取入口。 @param engine 延迟引用已构建 Engine。 @param worker 真实执行操作。 */
  constructor(
    private readonly repo: Repositories,
    private readonly engine: () => EngineForExecutor,
    private readonly worker: NovaWorkerPort,
  ) {}

  /** @param ticket 已接受工作单。 @param assignment 新尝试。 */
  start(ticket: Ticket, assignment: Assignment): void {
    this.enqueue({ kind: 'start', ticketId: ticket.id, assignmentId: assignment.id })
  }

  /** @param ticket 含等待输入的工作单。 @param assignment 接收输入的当前尝试。 */
  deliver(ticket: Ticket, assignment: Assignment): void {
    this.enqueue({ kind: 'deliver', ticketId: ticket.id, assignmentId: assignment.id })
  }

  /** @param ticket 已结束工作单。 @param assignment 需要排空的旧尝试。 @param reason 原因。 */
  stop(ticket: Ticket, assignment: Assignment, reason: string): void {
    this.enqueue({ kind: 'stop', ticketId: ticket.id, assignmentId: assignment.id, reason })
  }

  /** @returns 直到当前登记意图处理完毕的失败列表；并发调用共享同一次排空。 */
  drain(): Promise<ExecutionFailure[]> {
    if (this.draining) return this.draining
    this.draining = this.flush().finally(() => { this.draining = undefined })
    return this.draining
  }

  private enqueue(intent: Intent): void {
    this.queue.set(`${intent.kind}:${intent.ticketId}:${intent.assignmentId}`, intent)
  }

  private current(intent: Intent): Ticket | undefined {
    const ticket = this.repo.tickets.get(intent.ticketId)
    return ticket && !ticket.ended && latestAssignment(ticket)?.id === intent.assignmentId
      && latestAssignment(ticket)?.state !== 'ended' ? ticket : undefined
  }

  private async flush(): Promise<ExecutionFailure[]> {
    const failures: ExecutionFailure[] = []
    while (this.queue.size) {
      const entry = this.queue.entries().next().value
      if (!entry) break
      const [key, intent] = entry
      this.queue.delete(key)
      const saved = this.repo.tickets.get(intent.ticketId)
      const assignment = saved?.assignments.find(item => item.id === intent.assignmentId)
      if (!saved || !assignment) throw new Error('执行意图引用了不存在的领域记录。')
      const current = this.current(intent)
      if (intent.kind !== 'stop' && !current) continue
      try {
        switch (intent.kind) {
          case 'start': {
            await this.worker.prepare(saved, assignment)
            // 准备期间可能被人工停止；先释放刚建资源，不发布 started 或投递模型任务。
            if (!this.current(intent)) await this.worker.stop(saved, assignment, '准备期间工作单已失效')
            else {
              this.engine().assignmentStarted(intent.ticketId, intent.assignmentId)
              // 首次任务来自 ticket.origin，不一定出现在 undelivered；执行器仍需交付它。
              const started = this.current(intent)
              if (started) this.deliver(started, assignment)
            }
            break
          }
          case 'deliver': {
            const ids = await this.worker.deliver(saved, assignment)
            if (this.current(intent)) this.engine().inputsDelivered(intent.ticketId, intent.assignmentId, ids)
            break
          }
          case 'stop':
            await this.worker.stop(saved, assignment, intent.reason ?? '领域已结束此尝试')
            break
          default:
            assertNever(intent.kind)
        }
      } catch (cause) {
        failures.push({ ...intent, cause })
        if (this.current(intent)) {
          if (intent.kind === 'deliver') this.engine().deliveryFailed(intent.ticketId, intent.assignmentId, '输入未能投递，请检查执行器。')
          else this.engine().report(intent.ticketId, { state: 'failed', summary: '角色准备或执行失败，需排查后明确重试。' })
        }
      }
    }
    return failures
  }
}

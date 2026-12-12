/** Shared stage order and staffing for the desktop plan and server dispatch. */
import type { Run, Scenario, Team } from './protocol.ts'

const stages = {
  feature: ['spec', 'implement', 'review', 'merge', 'done'],
  fix: ['implement', 'review', 'merge', 'done'],
  review: ['review', 'merge', 'done'],
} as const

/** @param mode Published scenario mode. @returns Required stages in execution order. */
export function workflow(mode: Scenario['mode']) {
  return stages[mode]
}

/**
 * @param team Published stage assignments.
 * @param phase Current run stage.
 * @returns The role for agent work, or undefined for manual stages.
 */
export function stageRole(team: Team, phase: Run['phase']) {
  switch (phase) {
    case 'spec': return team.specRole
    case 'implement': return team.implementRole
    case 'review': return team.reviewRole
    default: return undefined
  }
}

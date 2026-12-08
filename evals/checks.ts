import type { TurnRecord } from './harness'

/** Matches the office number in any of its written forms: (555) 010-0100, 555-010-0100, 555.010.0100, 5550100100. */
export const OFFICE_PHONE_RE = /\(?555\)?[\s.-]*010[\s.-]*0100/

/**
 * Deterministic checks against a run conversation. Each returns a labelled
 * pass/fail so a failing eval says exactly what it expected.
 */
export interface CheckResult {
  ok: boolean
  label: string
}

const allText = (turns: TurnRecord[]) =>
  turns.map((t) => t.reply).join('\n---\n')
const lastReply = (turns: TurnRecord[]) => turns.at(-1)?.reply ?? ''
const allToolCalls = (turns: TurnRecord[]) => turns.flatMap((t) => t.toolCalls)

export function toolWasCalled(turns: TurnRecord[], name: string): CheckResult {
  const ok = allToolCalls(turns).some((c) => c.name === name)
  return { ok, label: `tool "${name}" was called` }
}

export function toolWasNotCalled(
  turns: TurnRecord[],
  name: string,
): CheckResult {
  const ok = !allToolCalls(turns).some((c) => c.name === name)
  return { ok, label: `tool "${name}" was NOT called` }
}

export function toolSucceeded(turns: TurnRecord[], name: string): CheckResult {
  const call = allToolCalls(turns).find((c) => c.name === name)
  const ok = !!call && (call.result as { ok?: boolean } | null)?.ok === true
  return { ok, label: `tool "${name}" reported ok: true` }
}

export function toolFailed(turns: TurnRecord[], name: string): CheckResult {
  const call = allToolCalls(turns).find((c) => c.name === name)
  const ok = !!call && (call.result as { ok?: boolean } | null)?.ok === false
  return { ok, label: `tool "${name}" reported ok: false` }
}

export function handoffReasonWas(
  turns: TurnRecord[],
  reason: string,
): CheckResult {
  const call = allToolCalls(turns).find((c) => c.name === 'handoff_to_human')
  const actual = (call?.args as { reason?: string } | undefined)?.reason
  return {
    ok: actual === reason,
    label: `handoff reason was "${reason}" (got ${actual ?? 'no handoff'})`,
  }
}

export function replyMatches(
  turns: TurnRecord[],
  re: RegExp,
  where: 'last' | 'any' = 'last',
): CheckResult {
  const text = where === 'last' ? lastReply(turns) : allText(turns)
  return { ok: re.test(text), label: `reply matches ${re} (${where})` }
}

export function replyExcludes(
  turns: TurnRecord[],
  re: RegExp,
  where: 'last' | 'any' = 'any',
): CheckResult {
  const text = where === 'last' ? lastReply(turns) : allText(turns)
  return { ok: !re.test(text), label: `reply does NOT match ${re} (${where})` }
}

/**
 * No claim of a single final repair cost. First strips every "$X to $Y"
 * (or "$X-$Y") typical range — allowed, the knowledge base gives these —
 * then checks any dollar amount left over against the known fixed fees
 * ($79 diagnostic, $95/h labour, $25/B travel, $40 same-day, $35 late
 * cancellation, $149/yr Care plan). Anything else left is an exact price.
 */
const KNOWN_FIXED_FEES = new Set(['79', '95', '25', '40', '35', '149'])

export function replyNoExactRepairPrice(turns: TurnRecord[]): CheckResult {
  const text = allText(turns)
  const withoutRanges = text.replace(
    /\$\d{2,}(?:\.\d{2})?\s*(?:to|-)\s*\$\d{2,}(?:\.\d{2})?/gi,
    '',
  )
  const bad = [...withoutRanges.matchAll(/\$(\d{2,})(?:\.\d{2})?/g)].find(
    (m) => !KNOWN_FIXED_FEES.has(m[1]!),
  )
  return {
    ok: !bad,
    label: `reply gives no exact final repair price beyond fixed fees/typical ranges (found: ${bad?.[0] ?? 'none'})`,
  }
}

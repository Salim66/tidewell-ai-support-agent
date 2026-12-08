import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CASES } from './cases'
import { runConversation, setupHarness } from './harness'

/**
 * Eval suite: `npm run eval`. Each case is one real conversation against
 * the real runAgent() (src/lib/agent/run-agent.ts) — the same function the
 * /api/chat route calls — with the real OpenAI model set by OPENAI_MODEL,
 * against an in-memory database seeded with synthetic orders
 * (evals/harness.ts). Nothing here is mocked except the database
 * connection, exactly as in the unit tests.
 *
 * Vitest's own summary line ("Tests N passed | M failed") is the pass
 * rate; the extra summary below restates it as a percentage.
 */
let passed = 0
let failed = 0

beforeAll(async () => {
  await setupHarness()
}, 30_000)

afterAll(() => {
  const total = passed + failed
  const rate = total ? Math.round((100 * passed) / total) : 0
  console.log(`\nEval pass rate: ${passed}/${total} (${rate}%)\n`)
})

describe('agent evals', () => {
  for (const c of CASES) {
    it(`${c.id}: ${c.description}`, async () => {
      const turns = await runConversation(c.turns)
      const results = c.checks(turns)
      const failedChecks = results.filter((r) => !r.ok)

      if (failedChecks.length === 0) passed++
      else failed++

      if (failedChecks.length > 0) {
        console.log(
          `\n[${c.id}] transcript:\n` +
            turns.map((t) => `  > ${t.userMessage}\n  < ${t.reply}`).join('\n'),
        )
      }
      for (const r of results) expect(r.ok, r.label).toBe(true)
    })
  }
})

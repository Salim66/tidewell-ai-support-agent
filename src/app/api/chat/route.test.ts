import { NextRequest } from 'next/server'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/test/pglite-supabase'

/**
 * Regression tests for the invalid_conversation / service_unavailable bug:
 * a database/infra failure (e.g. the Supabase schema not exposed, a
 * connection problem) was being reported to the customer identically to a
 * genuinely bad/unknown conversation id, and the real reason was never
 * logged. These run against the REAL route handler and the real
 * conversations.ts / database functions (via the PGlite stand-in used
 * throughout this project) — only the OpenAI call is mocked, to keep this
 * fast and free; the agent's own behaviour is covered by the eval suite.
 */

const h = vi.hoisted(() => ({ db: null as unknown as TestDatabase }))
vi.mock('@/lib/db/supabase', () => ({ getSupabase: () => h.db.client }))
vi.mock('@/lib/agent/run-agent', () => ({
  runAgent: vi.fn(async () => ({ text: 'Canned reply.', toolCalls: [] })),
}))

const { POST, GET } = await import('./route')
const { runAgent } = await import('@/lib/agent/run-agent')

/** SET LOCAL only applies for the rest of the current transaction. */
async function asServiceRole<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<{ rows: T[] }> {
  const rows = await h.db.db.transaction(async (tx) => {
    await tx.exec('set local role service_role')
    return (await tx.query<T>(sql, params)).rows
  })
  return { rows }
}

function postTo(body: Record<string, unknown>) {
  return POST(
    new NextRequest('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

beforeAll(async () => {
  h.db = await createTestDatabase()
}, 30_000)

beforeEach(() => {
  h.db.setFailing(false)
  vi.mocked(runAgent).mockClear()
  // getBusinessNow() needs this; the main vitest config loads no env file
  // on purpose (so a forgotten mock can never reach the real database).
  vi.stubEnv('BUSINESS_TIMEZONE', 'UTC')
})

describe('POST /api/chat — conversation creation and reuse', () => {
  it('a first-time customer (no conversationId) gets a new one, and it persists both messages', async () => {
    const res = await postTo({
      message: 'Hi, good morning! I need some help with my order.',
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      conversationId: string
      status: string
      reply: string
    }
    expect(body.conversationId).toMatch(/^[0-9a-f-]{36}$/)
    expect(body.reply).toBe('Canned reply.')
    expect(body.status).toBe('open')

    const rows = await asServiceRole<{ role: string; content: string }>(
      'select role, content from tidewell.messages where conversation_id = $1 order by id',
      [body.conversationId],
    )
    expect(rows.rows.map((r) => r.role)).toEqual(['user', 'assistant'])
    expect(rows.rows[0]!.content).toBe(
      'Hi, good morning! I need some help with my order.',
    )

    const conv = await asServiceRole<{ message_count: number }>(
      'select message_count from tidewell.conversations where id = $1',
      [body.conversationId],
    )
    expect(conv.rows[0]!.message_count).toBe(2)
  })

  it('a second message with that conversationId reuses the same conversation and sees the prior turn', async () => {
    const first = await postTo({ message: 'First message.' })
    const { conversationId } = (await first.json()) as {
      conversationId: string
    }

    const second = await postTo({ conversationId, message: 'Second message.' })
    expect(second.status).toBe(200)
    const body = (await second.json()) as { conversationId: string }
    expect(body.conversationId).toBe(conversationId)

    const rows = await asServiceRole<{ content: string }>(
      'select content from tidewell.messages where conversation_id = $1 order by id',
      [conversationId],
    )
    expect(rows.rows.map((r) => r.content)).toEqual([
      'First message.',
      'Canned reply.',
      'Second message.',
      'Canned reply.',
    ])
    // The second call's history passed to the agent includes the first turn.
    expect(vi.mocked(runAgent).mock.calls[1]![0].history).toEqual([
      { role: 'user', content: 'First message.' },
      { role: 'assistant', content: 'Canned reply.' },
    ])

    const conv = await asServiceRole<{ message_count: number }>(
      'select message_count from tidewell.conversations where id = $1',
      [conversationId],
    )
    expect(conv.rows[0]!.message_count).toBe(4)
  })

  it('a staff reply (role=staff) in history does not crash the agent, and reaches it as assistant context', async () => {
    const first = await postTo({ message: 'Hi there.' })
    const { conversationId } = (await first.json()) as {
      conversationId: string
    }
    await asServiceRole(
      `insert into tidewell.messages (conversation_id, role, content) values ($1, 'staff', $2)`,
      [conversationId, 'This is Lena from the office, following up.'],
    )

    const second = await postTo({ conversationId, message: 'Thanks!' })
    expect(second.status).toBe(200)
    expect(vi.mocked(runAgent).mock.calls[1]![0].history).toEqual([
      { role: 'user', content: 'Hi there.' },
      { role: 'assistant', content: 'Canned reply.' },
      { role: 'assistant', content: 'This is Lena from the office, following up.' },
    ])
  })

  it('a conversationId the server never issued is reported as invalid_conversation, not a server error', async () => {
    const res = await postTo({
      conversationId: crypto.randomUUID(),
      message: 'Hello?',
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid_conversation' })
    expect(vi.mocked(runAgent)).not.toHaveBeenCalled()
  })

  it('a malformed (non-UUID) conversationId is rejected by request validation, not treated as a new chat', async () => {
    const res = await postTo({
      conversationId: 'not-a-uuid',
      message: 'Hello?',
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid_request' })
  })
})

describe('POST /api/chat — regression: infra failure must not look like a bad conversationId', () => {
  it('a database failure while starting a new conversation returns service_unavailable (not invalid_conversation), and is logged', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      h.db.setFailing(true)
      const res = await postTo({
        message: 'Hi, good morning! I need some help with my order.',
      })
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ error: 'service_unavailable' })
      expect(vi.mocked(runAgent)).not.toHaveBeenCalled()

      // The real reason was logged server-side ...
      const logged = spy.mock.calls.map((c) => String(c[0])).join('\n')
      expect(logged).toContain('chat.conversation_start_failed')
      // ... without ever exposing the customer's own message text.
      expect(logged).not.toContain('good morning')
    } finally {
      spy.mockRestore()
      h.db.setFailing(false)
    }
  })

  it('a database failure while looking up an existing conversation also returns service_unavailable', async () => {
    const first = await postTo({ message: 'Hi there.' })
    const { conversationId } = (await first.json()) as {
      conversationId: string
    }

    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      h.db.setFailing(true)
      const res = await postTo({
        conversationId,
        message: 'Second message, during an outage.',
      })
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ error: 'service_unavailable' })
      const logged = spy.mock.calls.map((c) => String(c[0])).join('\n')
      // Whichever database call hit the fault first (validating the id vs.
      // reading its status) — both are legitimate, distinct log events;
      // what must hold is that it's logged as OUR failure, not the
      // customer's bad request, and the response reflects that (503 above).
      expect(logged).toMatch(
        /chat\.(conversation_start_failed|conversation_lookup_failed)/,
      )
    } finally {
      spy.mockRestore()
      h.db.setFailing(false)
    }
  })
})

function getPoll(conversationId: string, after?: number) {
  const qs = new URLSearchParams({ conversationId })
  if (after !== undefined) qs.set('after', String(after))
  return GET(new NextRequest(`http://localhost/api/chat?${qs}`))
}

describe('GET /api/chat — polling for staff replies', () => {
  it('a malformed or missing conversationId is rejected', async () => {
    const res = await GET(new NextRequest('http://localhost/api/chat'))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid_request' })
  })

  it('an unknown conversationId is reported as invalid_conversation', async () => {
    const res = await getPoll(crypto.randomUUID())
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid_conversation' })
  })

  it('returns the full history with no cursor, and only newer rows with one', async () => {
    const first = await postTo({ message: 'Hi there.' })
    const { conversationId } = (await first.json()) as {
      conversationId: string
      messageIds: { user: number; assistant: number }
    }

    const all = await getPoll(conversationId)
    expect(all.status).toBe(200)
    const allBody = (await all.json()) as {
      status: string
      messages: { id: number; role: string; content: string }[]
    }
    expect(allBody.status).toBe('open')
    expect(allBody.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    // Never leaks tool_calls or any other internal field to the customer.
    expect(allBody.messages[0]).toEqual({
      id: expect.any(Number),
      role: 'user',
      content: 'Hi there.',
      createdAt: expect.any(String),
    })

    const lastId = allBody.messages[1]!.id
    const afterAll = await getPoll(conversationId, lastId)
    expect((await afterAll.json()).messages).toEqual([])
  })

  it('a staff reply (inserted exactly as send_staff_reply would) is visible to a poll', async () => {
    const first = await postTo({ message: 'Hi there.' })
    const { conversationId } = (await first.json()) as {
      conversationId: string
    }
    const before = await getPoll(conversationId)
    const beforeIds = (
      (await before.json()) as { messages: { id: number }[] }
    ).messages.map((m) => m.id)
    const cursor = Math.max(...beforeIds)

    await asServiceRole(
      `insert into tidewell.messages (conversation_id, role, content) values ($1, 'staff', $2)`,
      [conversationId, 'We will call you back shortly.'],
    )

    const after = await getPoll(conversationId, cursor)
    const afterBody = (await after.json()) as {
      messages: { role: string; content: string }[]
    }
    expect(afterBody.messages).toEqual([
      { id: expect.any(Number), role: 'staff', content: 'We will call you back shortly.', createdAt: expect.any(String) },
    ])
  })

  it('is refused once a conversation is polled too fast', async () => {
    const first = await postTo({ message: 'Hi there.' })
    const { conversationId } = (await first.json()) as {
      conversationId: string
    }
    const results = []
    for (let i = 0; i < 10; i++) results.push(await getPoll(conversationId))
    expect(results.some((r) => r.status === 429)).toBe(true)
  })
})

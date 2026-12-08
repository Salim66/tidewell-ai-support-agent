import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createTestDatabase,
  TEST_STAFF_PASSWORD,
  type TestDatabase,
} from '@/test/pglite-supabase'

/* Staff reply, against the REAL send_staff_reply (proposal 0005). */

const h = vi.hoisted(() => ({
  db: null as unknown as TestDatabase,
  jar: new Map<string, { value: string }>(),
}))
vi.mock('@/lib/db/supabase', () => ({ getSupabase: () => h.db.client }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      h.jar.has(name) ? { name, value: h.jar.get(name)!.value } : undefined,
    set: (name: string, value: string) => h.jar.set(name, { value }),
    delete: (name: string) => h.jar.delete(name),
  }),
  headers: async () => new Headers(),
}))
class RedirectError extends Error {}
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new RedirectError(url)
  },
}))

const { attemptStaffLogin } = await import('@/lib/auth/session')
const { sendStaffReply } = await import('./replies')

async function conversation(): Promise<string> {
  const r = await h.db.client
    .from('conversations')
    .insert({})
    .select('id')
    .single()
  return (r.data as { id: string }).id
}

beforeAll(async () => {
  h.db = await createTestDatabase()
}, 60_000)
beforeEach(async () => {
  h.jar.clear()
  await h.db.asOwner('delete from tidewell.staff_login_attempts')
})

describe('staff reply', () => {
  it('requires a live staff session', async () => {
    const id = await conversation()
    await expect(sendStaffReply(id, 'hello')).rejects.toBeInstanceOf(
      RedirectError,
    )
  })

  it('sends a reply and bumps the conversation message count', async () => {
    const id = await conversation()
    await attemptStaffLogin(TEST_STAFF_PASSWORD)
    expect(await sendStaffReply(id, 'We will call you back shortly.')).toEqual(
      { ok: true },
    )
    const conv = await h.db.client
      .from('conversations')
      .select('message_count')
      .eq('id', id)
      .maybeSingle()
    expect((conv.data as { message_count: number }).message_count).toBe(1)

    const msgs = await h.db.client
      .from('messages')
      .select('role, content')
      .eq('conversation_id', id)
      .order('id', { ascending: true })
    expect(msgs.data).toEqual([
      { role: 'staff', content: 'We will call you back shortly.' },
    ])
  })

  it('rejects empty content', async () => {
    const id = await conversation()
    await attemptStaffLogin(TEST_STAFF_PASSWORD)
    expect(await sendStaffReply(id, '   ')).toEqual({
      ok: false,
      reason: 'empty_content',
    })
  })

  it('rejects content over 4000 characters', async () => {
    const id = await conversation()
    await attemptStaffLogin(TEST_STAFF_PASSWORD)
    expect(await sendStaffReply(id, 'x'.repeat(4001))).toEqual({
      ok: false,
      reason: 'too_long',
    })
  })

  it('reports an unknown conversation rather than a raw database error', async () => {
    await attemptStaffLogin(TEST_STAFF_PASSWORD)
    expect(
      await sendStaffReply('00000000-0000-4000-8000-00000000dead', 'hi'),
    ).toEqual({ ok: false, reason: 'not_found' })
  })

  it('rejects a malformed conversation id before calling the database', async () => {
    await attemptStaffLogin(TEST_STAFF_PASSWORD)
    await expect(sendStaffReply('not-a-uuid', 'hi')).rejects.toThrow()
  })
})

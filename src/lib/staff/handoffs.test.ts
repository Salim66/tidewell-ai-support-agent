import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createTestDatabase,
  TEST_STAFF_PASSWORD,
  type TestDatabase,
} from '@/test/pglite-supabase'

/* Staff handoff resolution, against the REAL resolve_handoff (proposal 0005). */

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
const { resolveHandoffAsStaff } = await import('./handoffs')

async function handedOffConversationWithHandoff(): Promise<{
  conversationId: string
  handoffId: string
}> {
  const conv = await h.db.client
    .from('conversations')
    .insert({})
    .select('id')
    .single()
  const conversationId = (conv.data as { id: string }).id
  await h.db.client
    .from('conversations')
    .update({ status: 'handed_off' })
    .eq('id', conversationId)
  const handoff = await h.db.client
    .from('handoffs')
    .insert({
      conversation_id: conversationId,
      reason: 'customer_request',
      summary: 'wants a person',
    })
    .select('id')
    .single()
  return { conversationId, handoffId: (handoff.data as { id: string }).id }
}

beforeAll(async () => {
  h.db = await createTestDatabase()
}, 60_000)
beforeEach(async () => {
  h.jar.clear()
  await h.db.asOwner('delete from tidewell.staff_login_attempts')
})

describe('staff handoff resolution', () => {
  it('requires a live staff session', async () => {
    const { handoffId } = await handedOffConversationWithHandoff()
    await expect(resolveHandoffAsStaff(handoffId)).rejects.toBeInstanceOf(
      RedirectError,
    )
  })

  it('resolves an open handoff and reopens the conversation', async () => {
    const { conversationId, handoffId } =
      await handedOffConversationWithHandoff()
    await attemptStaffLogin(TEST_STAFF_PASSWORD)
    expect(await resolveHandoffAsStaff(handoffId)).toEqual({ ok: true })

    const conv = await h.db.client
      .from('conversations')
      .select('status')
      .eq('id', conversationId)
      .maybeSingle()
    expect((conv.data as { status: string }).status).toBe('open')
  })

  it('refuses to resolve the same handoff twice', async () => {
    const { handoffId } = await handedOffConversationWithHandoff()
    await attemptStaffLogin(TEST_STAFF_PASSWORD)
    expect(await resolveHandoffAsStaff(handoffId)).toEqual({ ok: true })
    expect(await resolveHandoffAsStaff(handoffId)).toEqual({
      ok: false,
      reason: 'not_open',
    })
  })

  it('keeps the conversation handed off while another handoff is still open', async () => {
    const { conversationId, handoffId } =
      await handedOffConversationWithHandoff()
    const second = await h.db.client
      .from('handoffs')
      .insert({
        conversation_id: conversationId,
        reason: 'other',
        summary: 'second reason',
      })
      .select('id')
      .single()
    await attemptStaffLogin(TEST_STAFF_PASSWORD)
    await resolveHandoffAsStaff(handoffId)

    const conv = await h.db.client
      .from('conversations')
      .select('status')
      .eq('id', conversationId)
      .maybeSingle()
    expect((conv.data as { status: string }).status).toBe('handed_off')

    await resolveHandoffAsStaff((second.data as { id: string }).id)
    const convAfter = await h.db.client
      .from('conversations')
      .select('status')
      .eq('id', conversationId)
      .maybeSingle()
    expect((convAfter.data as { status: string }).status).toBe('open')
  })

  it('rejects a malformed handoff id before calling the database', async () => {
    await attemptStaffLogin(TEST_STAFF_PASSWORD)
    await expect(resolveHandoffAsStaff('not-a-uuid')).rejects.toThrow()
  })
})

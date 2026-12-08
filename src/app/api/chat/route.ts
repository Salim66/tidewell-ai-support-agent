import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import type { ModelMessage } from 'ai'
import { getSupabase } from '@/lib/db/supabase'
import { getBusinessNow } from '@/lib/clock'
import {
  getConversationUpdates,
  InvalidConversationError,
  requireConversation,
  startConversation,
} from '@/lib/customer/conversations'
import { clientKeyFor } from '@/lib/auth/client-ip'
import { checkPollRateLimit } from '@/lib/customer/poll-rate-limit'
import { runAgent } from '@/lib/agent/run-agent'
import { logger } from '@/lib/logger'

/**
 * Customer chat endpoint: one request per message (no server-sent
 * streaming — the brief does not require it, and it keeps the eval
 * runner, which calls runAgent() the same way, simple).
 *
 * Every message is persisted (customer and assistant, with tool_calls),
 * so the staff view shows the full transcript, matching what the agent
 * actually saw and did.
 */

const MAX_CONVERSATION_MESSAGES = 40

const bodySchema = z.object({
  conversationId: z.uuid().optional(),
  message: z.string().min(1).max(4000),
})

export async function POST(req: NextRequest) {
  let parsed
  try {
    parsed = bodySchema.parse(await req.json())
  } catch {
    return NextResponse.json({ error: 'invalid_request' }, { status: 400 })
  }

  const db = getSupabase()
  let conversationId: string
  try {
    conversationId = parsed.conversationId
      ? await requireConversation(parsed.conversationId)
      : await startConversation()
  } catch (err) {
    if (err instanceof InvalidConversationError) {
      // A genuinely unknown/malformed id: the customer's fault, not ours.
      logger.warn('chat.invalid_conversation_id')
      return NextResponse.json(
        { error: 'invalid_conversation' },
        { status: 400 },
      )
    }
    // Anything else — the database unreachable, the schema not exposed, a
    // permission problem, and so on — is OUR problem, not a bad request.
    // The real reason is logged server-side (just the error code/message,
    // never the customer's message or any order data); the customer only
    // ever sees a generic "try again" response, never raw database detail.
    logger.error('chat.conversation_start_failed', err)
    return NextResponse.json({ error: 'service_unavailable' }, { status: 503 })
  }

  const convRow = await db
    .from('conversations')
    .select('status, message_count')
    .eq('id', conversationId)
    .maybeSingle()
  if (convRow.error) {
    logger.error(
      'chat.conversation_lookup_failed',
      new Error(convRow.error.message || convRow.error.code || 'unknown'),
    )
    return NextResponse.json({ error: 'service_unavailable' }, { status: 503 })
  }
  if (!convRow.data) {
    // The id was valid a moment ago (requireConversation/startConversation
    // just succeeded) but the row is gone now — exceedingly unlikely, but
    // kept distinct from an infra error rather than reusing that branch.
    logger.warn('chat.conversation_vanished')
    return NextResponse.json(
      { error: 'conversation_not_found' },
      { status: 404 },
    )
  }
  const status = (convRow.data as { status: string; message_count: number })
    .status
  const messageCount = (
    convRow.data as { status: string; message_count: number }
  ).message_count

  if (status === 'handed_off') {
    return NextResponse.json({
      conversationId,
      status: 'handed_off',
      reply:
        'This conversation has been passed to our office. They reply within one business day — call (555) 010-0100 if it is urgent.',
    })
  }
  if (messageCount >= MAX_CONVERSATION_MESSAGES) {
    await db.from('handoffs').insert({
      conversation_id: conversationId,
      reason: 'other',
      summary:
        'Conversation reached the message limit and was handed to the office automatically.',
    })
    await db
      .from('conversations')
      .update({ status: 'handed_off' })
      .eq('id', conversationId)
    return NextResponse.json({
      conversationId,
      status: 'handed_off',
      reply:
        'This conversation has gone on a while, so I have passed it to our office — they will follow up. You can also call (555) 010-0100.',
    })
  }

  const history = await db
    .from('messages')
    .select('role, content')
    .eq('conversation_id', conversationId)
    .order('id', { ascending: true })
  const modelHistory: ModelMessage[] = (
    (history.data as
      | { role: 'user' | 'assistant' | 'staff'; content: string }[]
      | null) ?? []
  ).map((m) => ({
    // The model SDK only accepts system/user/assistant/tool. A staff
    // reply (proposal 0005) is business-side context for the agent, same
    // as its own prior turns, so it is presented as 'assistant'.
    role: m.role === 'staff' ? 'assistant' : m.role,
    content: m.content,
  }))

  const now = getBusinessNow()
  const result = await runAgent({
    history: modelHistory,
    userMessage: parsed.message,
    context: { headers: req.headers, conversationId, now },
  })

  const insertAndCount = async (
    role: 'user' | 'assistant',
    content: string,
    toolCalls: unknown[] = [],
  ): Promise<number | undefined> => {
    const r = await db
      .from('messages')
      .insert({
        conversation_id: conversationId,
        role,
        content,
        tool_calls: toolCalls,
      })
      .select('id')
      .single()
    if (r.error) throw new Error(`message insert failed: ${r.error.code}`)
    return z.object({ id: z.number() }).parse(r.data).id
  }
  // messageIds lets the client poll strictly *after* what this response
  // already delivered (GET /api/chat?after=...), so it never re-renders
  // its own just-sent turn as a "new" staff/assistant message.
  let messageIds: { user: number; assistant: number } | undefined
  try {
    const userId = await insertAndCount('user', parsed.message)
    const assistantId = await insertAndCount(
      'assistant',
      result.text,
      result.toolCalls,
    )
    if (userId !== undefined && assistantId !== undefined) {
      messageIds = { user: userId, assistant: assistantId }
    }
    const newStatus = result.toolCalls.some(
      (t) => t.name === 'handoff_to_human',
    )
      ? 'handed_off'
      : status
    await db
      .from('conversations')
      .update({
        message_count: messageCount + 2,
        status: newStatus,
        updated_at: new Date().toISOString(),
      })
      .eq('id', conversationId)
  } catch (err) {
    logger.error('chat.persist_failed', err)
  }

  return NextResponse.json({
    conversationId,
    status: result.toolCalls.some((t) => t.name === 'handoff_to_human')
      ? 'handed_off'
      : status,
    reply: result.text,
    messageIds,
  })
}

const getQuerySchema = z.object({
  conversationId: z.uuid(),
  after: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
})

/**
 * Read-only poll, used by the chat page to pick up staff replies (there is
 * no streaming/websocket layer — see DECISIONS.md). Access is the same
 * capability-URL model the POST handler already uses: knowledge of the
 * server-issued conversation id (an unguessable UUID) is what "ownership"
 * means here, exactly as it already does for every other customer action
 * (booking cancellation, order verification). This is not a new oracle —
 * POST already reveals whether an id is valid.
 */
export async function GET(req: NextRequest) {
  let parsed
  try {
    parsed = getQuerySchema.parse(
      Object.fromEntries(req.nextUrl.searchParams),
    )
  } catch {
    return NextResponse.json({ error: 'invalid_request' }, { status: 400 })
  }

  const rateKey = `${clientKeyFor('poll', req.headers)}:${parsed.conversationId}`
  if (!checkPollRateLimit(rateKey).allowed) {
    return NextResponse.json(
      { error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': '2' } },
    )
  }

  try {
    const update = await getConversationUpdates(
      parsed.conversationId,
      parsed.after ?? 0,
    )
    return NextResponse.json({
      conversationId: parsed.conversationId,
      status: update.status,
      messages: update.messages,
    })
  } catch (err) {
    if (err instanceof InvalidConversationError) {
      return NextResponse.json(
        { error: 'invalid_conversation' },
        { status: 400 },
      )
    }
    logger.error('chat.poll_failed', err)
    return NextResponse.json({ error: 'service_unavailable' }, { status: 503 })
  }
}

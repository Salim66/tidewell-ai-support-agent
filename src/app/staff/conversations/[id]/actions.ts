'use server'

import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { sendStaffReply } from '@/lib/staff/replies'
import { logger } from '@/lib/logger'

export type ReplyState = { error?: string } | undefined

const REPLY_MESSAGES = {
  session_invalid: 'Your session has expired. Please sign in again.',
  empty_content: 'Enter a reply before sending.',
  too_long: 'That reply is too long (4000 characters max).',
  not_found: 'This conversation no longer exists.',
} as const

const input = z.object({
  conversationId: z.uuid(),
  content: z.string().min(1).max(4000),
})

export async function replyAction(
  _prev: ReplyState,
  formData: FormData,
): Promise<ReplyState> {
  const parsed = input.safeParse({
    conversationId: formData.get('conversationId'),
    content: formData.get('content'),
  })
  if (!parsed.success) return { error: 'Enter a reply before sending.' }

  let result
  try {
    result = await sendStaffReply(parsed.data.conversationId, parsed.data.content)
  } catch (err) {
    logger.error('staff.send_reply_failed', err)
    return { error: 'Could not send that reply right now.' }
  }
  if (!result.ok) return { error: REPLY_MESSAGES[result.reason] }

  revalidatePath(`/staff/conversations/${parsed.data.conversationId}`)
  return undefined
}

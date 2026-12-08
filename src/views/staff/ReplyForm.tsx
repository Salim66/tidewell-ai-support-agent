'use client'

import { useActionState, useRef } from 'react'
import {
  replyAction,
  type ReplyState,
} from '@/app/staff/conversations/[id]/actions'
import { Button } from '@/components/ui/Button'

export function ReplyForm({ conversationId }: { conversationId: string }) {
  const formRef = useRef<HTMLFormElement>(null)
  const [state, action, pending] = useActionState<ReplyState, FormData>(
    async (prev, formData) => {
      const result = await replyAction(prev, formData)
      if (!result?.error) formRef.current?.reset()
      return result
    },
    undefined,
  )

  return (
    <form ref={formRef} action={action} className="flex flex-col gap-2">
      <input type="hidden" name="conversationId" value={conversationId} />
      <label htmlFor="reply-content" className="text-sm font-medium">
        Reply to the customer
      </label>
      <textarea
        id="reply-content"
        name="content"
        required
        maxLength={4000}
        rows={3}
        placeholder="Type a reply…"
        className="focus:outline-brand-600 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-2"
      />
      {state?.error && (
        <p role="alert" className="text-sm text-red-700">
          {state.error}
        </p>
      )}
      <Button type="submit" disabled={pending} className="self-start">
        {pending ? 'Sending…' : 'Send reply'}
      </Button>
    </form>
  )
}

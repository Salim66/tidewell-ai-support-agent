'use client'

import { useActionState } from 'react'
import { resolveHandoffAction, type ActionState } from '@/app/staff/actions'
import { Button } from '@/components/ui/Button'

export function HandoffActions({ handoffId }: { handoffId: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(
    resolveHandoffAction,
    undefined,
  )

  if (state?.success) {
    return <span className="text-xs text-slate-500">Resolved</span>
  }

  return (
    <form action={action} className="flex flex-col items-start gap-1">
      <input type="hidden" name="handoffId" value={handoffId} />
      <Button variant="secondary" type="submit" disabled={pending}>
        {pending ? 'Resolving…' : 'Resolve'}
      </Button>
      {state?.error && (
        <p role="alert" className="text-xs text-red-700">
          {state.error}
        </p>
      )}
    </form>
  )
}

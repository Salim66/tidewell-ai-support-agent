'use client'

import { useActionState, useState } from 'react'
import {
  cancelBookingAction,
  confirmBookingAction,
  type ActionState,
} from '@/app/staff/actions'
import { Button } from '@/components/ui/Button'

export function BookingActions({
  bookingId,
  status,
}: {
  bookingId: string
  status: 'requested' | 'confirmed' | 'cancelled'
}) {
  const [confirmState, confirmAction, confirming] = useActionState<
    ActionState,
    FormData
  >(confirmBookingAction, undefined)
  const [cancelState, cancelAction, cancelling] = useActionState<
    ActionState,
    FormData
  >(cancelBookingAction, undefined)
  const [showCancel, setShowCancel] = useState(false)

  if (confirmState?.success || cancelState?.success) {
    return (
      <span className="text-xs text-slate-500">
        {cancelState?.success ? 'Cancelled' : 'Confirmed'}
      </span>
    )
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <div className="flex gap-2">
        {status === 'requested' && (
          <form action={confirmAction}>
            <input type="hidden" name="bookingId" value={bookingId} />
            <Button type="submit" disabled={confirming || cancelling}>
              {confirming ? 'Confirming…' : 'Confirm'}
            </Button>
          </form>
        )}
        {status !== 'cancelled' &&
          (showCancel ? (
            <form action={cancelAction} className="flex items-center gap-1">
              <input type="hidden" name="bookingId" value={bookingId} />
              <input
                name="reason"
                placeholder="Reason (optional)"
                maxLength={300}
                className="rounded border border-slate-300 px-2 py-1 text-xs"
              />
              <Button
                variant="secondary"
                type="submit"
                disabled={confirming || cancelling}
              >
                {cancelling ? 'Cancelling…' : 'Confirm cancel'}
              </Button>
            </form>
          ) : (
            <Button
              variant="secondary"
              type="button"
              onClick={() => setShowCancel(true)}
            >
              Cancel
            </Button>
          ))}
      </div>
      {(confirmState?.error || cancelState?.error) && (
        <p role="alert" className="text-xs text-red-700">
          {confirmState?.error ?? cancelState?.error}
        </p>
      )}
    </div>
  )
}

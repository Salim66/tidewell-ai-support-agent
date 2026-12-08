'use client'

import { useEffect } from 'react'
import { Button } from '@/components/ui/Button'

/**
 * Never show raw error messages: they can contain internal details.
 * The digest lets staff match the server log line.
 */
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    console.error('client_error', error.digest)
  }, [error])

  return (
    <main className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="text-xl font-semibold">Something went wrong</h1>
      <p className="text-sm text-slate-600">
        Please try again. If it keeps happening, call our office on (555)
        010-0100.
      </p>
      {error.digest && (
        <p className="text-xs text-slate-400">Reference: {error.digest}</p>
      )}
      <div>
        <Button onClick={reset}>Try again</Button>
      </div>
    </main>
  )
}

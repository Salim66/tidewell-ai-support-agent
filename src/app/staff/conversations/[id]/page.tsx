import Link from 'next/link'
import { notFound } from 'next/navigation'
import { z } from 'zod'
import { requireStaff } from '@/lib/auth/session'
import { getTranscript } from '@/lib/staff/dashboard'
import { Transcript } from '@/views/staff/Transcript'

export default async function ConversationPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  await requireStaff()
  const { id } = await params
  const parsedId = z.uuid().safeParse(id)
  if (!parsedId.success) notFound()

  const messages = await getTranscript(parsedId.data)

  return (
    <main className="mx-auto max-w-3xl p-6">
      <div className="mb-6">
        <Link href="/staff" className="text-brand-700 text-sm underline">
          &larr; Back to office
        </Link>
        <h1 className="mt-2 text-xl font-semibold">Conversation transcript</h1>
      </div>
      {messages.length === 0 ? (
        <p className="text-sm text-slate-500">
          No messages, or the conversation ID is unknown.
        </p>
      ) : (
        <Transcript messages={messages} />
      )}
    </main>
  )
}

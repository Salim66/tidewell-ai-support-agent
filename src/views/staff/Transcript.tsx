import { Card } from '@/components/ui/Card'
import type { Message } from '@/lib/staff/dashboard'

export function Transcript({ messages }: { messages: Message[] }) {
  return (
    <ol className="flex flex-col gap-3">
      {messages.map((m) => (
        <li key={m.id}>
          <Card className={m.role === 'user' ? 'bg-slate-50' : 'bg-brand-50'}>
            <div className="mb-1 flex items-center justify-between text-xs text-slate-500">
              <span className="font-medium">
                {m.role === 'user' ? 'Customer' : 'Assistant'}
              </span>
              <span>{new Date(m.created_at).toLocaleString()}</span>
            </div>
            <p className="text-sm whitespace-pre-wrap">{m.content}</p>
            {m.tool_calls.length > 0 && (
              <details className="mt-2 text-xs text-slate-500">
                <summary className="cursor-pointer">
                  {m.tool_calls.length} tool call
                  {m.tool_calls.length === 1 ? '' : 's'}
                </summary>
                <pre className="mt-1 overflow-x-auto rounded bg-slate-100 p-2">
                  {JSON.stringify(m.tool_calls, null, 2)}
                </pre>
              </details>
            )}
          </Card>
        </li>
      ))}
    </ol>
  )
}

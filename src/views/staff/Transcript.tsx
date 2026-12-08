import { Card } from '@/components/ui/Card'
import { Markdown } from '@/components/Markdown'
import type { Message } from '@/lib/staff/dashboard'

export function Transcript({ messages }: { messages: Message[] }) {
  return (
    <ol className="flex flex-col gap-3">
      {messages.map((m) => (
        <li key={m.id}>
          <Card
            className={
              m.role === 'user'
                ? 'bg-slate-50'
                : m.role === 'staff'
                  ? 'bg-amber-50'
                  : 'bg-brand-50'
            }
          >
            <div className="mb-1 flex items-center justify-between text-xs text-slate-500">
              <span className="font-medium">
                {m.role === 'user'
                  ? 'Customer'
                  : m.role === 'staff'
                    ? 'Office (you)'
                    : 'Assistant'}
              </span>
              <span>{new Date(m.created_at).toLocaleString()}</span>
            </div>
            <div className="text-sm whitespace-pre-wrap">
              {m.role === 'user' ? m.content : <Markdown text={m.content} />}
            </div>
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

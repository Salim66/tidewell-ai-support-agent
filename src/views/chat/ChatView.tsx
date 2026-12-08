'use client'

import { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
}

/**
 * Customer chat. One request per message (POST /api/chat); the server
 * keeps conversation state. No customer accounts — the conversation ID
 * returned by the server is kept only in memory for this tab.
 */
export function ChatView() {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: "Hi! I'm the Tidewell assistant. I can answer questions about pricing, service areas and policies, check an order's status, book a repair visit, or cancel a booking. How can I help?",
    },
  ])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [handedOff, setHandedOff] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const conversationId = useRef<string | undefined>(undefined)
  const inputId = useId()

  async function send(e: React.FormEvent) {
    e.preventDefault()
    const text = input.trim()
    if (!text || sending || handedOff) return
    setInput('')
    setError(null)
    setSending(true)
    setMessages((m) => [...m, { id: crypto.randomUUID(), role: 'user', text }])

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: conversationId.current,
          message: text,
        }),
      })
      if (!res.ok) throw new Error(`status ${res.status}`)
      const data = (await res.json()) as {
        conversationId: string
        status: string
        reply: string
      }
      conversationId.current = data.conversationId
      setMessages((m) => [
        ...m,
        { id: crypto.randomUUID(), role: 'assistant', text: data.reply },
      ])
      if (data.status === 'handed_off') setHandedOff(true)
    } catch {
      setError(
        'Sorry, something went wrong sending that. Please try again, or call (555) 010-0100.',
      )
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="flex h-full flex-col gap-4">
      <Card className="flex-1 overflow-y-auto">
        <ol className="flex flex-col gap-3" aria-live="polite">
          {messages.map((m) => (
            <li
              key={m.id}
              className={
                m.role === 'user' ? 'self-end text-right' : 'self-start'
              }
            >
              <div
                className={
                  m.role === 'user'
                    ? 'bg-brand-600 inline-block rounded-lg px-3 py-2 text-sm text-white'
                    : 'inline-block rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-900'
                }
              >
                {m.text}
              </div>
            </li>
          ))}
          {sending && (
            <li className="self-start text-sm text-slate-500">Thinking…</li>
          )}
        </ol>
      </Card>
      {handedOff && (
        <p className="text-sm text-slate-600">
          This conversation has been passed to our office. They reply within one
          business day — call (555) 010-0100 if it is urgent.
        </p>
      )}
      {error && <p className="text-sm text-red-700">{error}</p>}
      <form onSubmit={send} className="flex gap-2">
        <label htmlFor={inputId} className="sr-only">
          Message
        </label>
        <input
          id={inputId}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={sending || handedOff}
          maxLength={4000}
          placeholder={
            handedOff ? 'Conversation handed to the office' : 'Type a message…'
          }
          className="focus:outline-brand-600 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-2 disabled:bg-slate-50"
        />
        <Button type="submit" disabled={sending || handedOff || !input.trim()}>
          Send
        </Button>
      </form>
    </div>
  )
}

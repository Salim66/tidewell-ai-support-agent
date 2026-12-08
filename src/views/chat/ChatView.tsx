'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Markdown } from '@/components/Markdown'

interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'staff'
  text: string
}

const POLL_INTERVAL_MS = 4000

/**
 * Customer chat. One request per message (POST /api/chat); the server
 * keeps conversation state. No customer accounts — the conversation ID
 * returned by the server is kept only in this tab's state.
 *
 * There is no streaming/websocket layer (see DECISIONS.md), so staff
 * replies reach this tab by polling GET /api/chat?after=<lastId>, which
 * only ever returns messages newer than what this tab has already shown
 * (never anything the POST response itself already delivered). Polling is
 * paused while the tab is hidden (Page Visibility API) and resumes with
 * an immediate catch-up poll when it becomes visible again.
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
  const [conversationId, setConversationId] = useState<string | undefined>(
    undefined,
  )
  const lastSeenId = useRef(0)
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
        body: JSON.stringify({ conversationId, message: text }),
      })
      if (!res.ok) throw new Error(`status ${res.status}`)
      const data = (await res.json()) as {
        conversationId: string
        status: string
        reply: string
        messageIds?: { user: number; assistant: number }
      }
      setConversationId(data.conversationId)
      if (data.messageIds) {
        lastSeenId.current = Math.max(
          lastSeenId.current,
          data.messageIds.user,
          data.messageIds.assistant,
        )
      }
      setMessages((m) => [
        ...m,
        { id: crypto.randomUUID(), role: 'assistant', text: data.reply },
      ])
      setHandedOff(data.status === 'handed_off')
    } catch {
      setError(
        'Sorry, something went wrong sending that. Please try again, or call (555) 010-0100.',
      )
    } finally {
      setSending(false)
    }
  }

  useEffect(() => {
    if (!conversationId) return

    let cancelled = false
    async function poll() {
      try {
        const res = await fetch(
          `/api/chat?conversationId=${conversationId}&after=${lastSeenId.current}`,
        )
        if (!res.ok || cancelled) return
        const data = (await res.json()) as {
          status: string
          messages: { id: number; role: string; content: string }[]
        }
        if (cancelled) return
        if (data.messages.length > 0) {
          setMessages((m) => [
            ...m,
            ...data.messages
              .filter((msg) => msg.role === 'staff')
              .map((msg) => ({
                id: crypto.randomUUID(),
                role: 'staff' as const,
                text: msg.content,
              })),
          ])
          lastSeenId.current = Math.max(
            lastSeenId.current,
            ...data.messages.map((msg) => msg.id),
          )
        }
        setHandedOff(data.status === 'handed_off')
      } catch {
        // A missed poll just tries again next tick; nothing to show the
        // customer for a transient network blip.
      }
    }

    let interval: ReturnType<typeof setInterval> | undefined
    function startPolling() {
      if (interval) return
      interval = setInterval(poll, POLL_INTERVAL_MS)
    }
    function stopPolling() {
      if (!interval) return
      clearInterval(interval)
      interval = undefined
    }
    function onVisibilityChange() {
      if (document.hidden) {
        stopPolling()
      } else {
        void poll() // catch up immediately on return
        startPolling()
      }
    }

    if (!document.hidden) startPolling()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      cancelled = true
      stopPolling()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [conversationId])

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
              {m.role === 'staff' && (
                <div className="mb-0.5 text-xs font-medium text-amber-700">
                  Office
                </div>
              )}
              <div
                className={
                  m.role === 'user'
                    ? 'bg-brand-600 inline-block rounded-lg px-3 py-2 text-sm text-white'
                    : m.role === 'staff'
                      ? 'inline-block rounded-lg bg-amber-50 px-3 py-2 text-sm text-slate-900'
                      : 'inline-block rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-900'
                }
              >
                {m.role === 'user' ? m.text : <Markdown text={m.text} />}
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

import Link from 'next/link'
import { Card } from '@/components/ui/Card'
import type {
  ConversationSummary,
  Handoff,
  StaffBooking,
} from '@/lib/staff/dashboard'
import { HandoffActions } from '@/views/staff/HandoffActions'
import { BookingActions } from '@/views/staff/BookingActions'

function Badge({
  children,
  tone,
}: {
  children: React.ReactNode
  tone: 'open' | 'done' | 'warn'
}) {
  const cls = {
    open: 'bg-amber-100 text-amber-800',
    done: 'bg-slate-100 text-slate-600',
    warn: 'bg-red-100 text-red-800',
  }[tone]
  return (
    <span className={`rounded px-2 py-0.5 text-xs font-medium ${cls}`}>
      {children}
    </span>
  )
}

export function StaffDashboard({
  conversations,
  handoffs,
  bookings,
}: {
  conversations: ConversationSummary[]
  handoffs: Handoff[]
  bookings: StaffBooking[]
}) {
  return (
    <div className="flex flex-col gap-8">
      <section>
        <h2 className="mb-3 text-base font-semibold">
          Handoffs ({handoffs.filter((h) => h.status === 'open').length} open)
        </h2>
        <Card className="overflow-x-auto">
          {handoffs.length === 0 ? (
            <p className="text-sm text-slate-500">No handoffs yet.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-4">When</th>
                  <th className="py-2 pr-4">Reason</th>
                  <th className="py-2 pr-4">Summary</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">Conversation</th>
                  <th className="py-2">Action</th>
                </tr>
              </thead>
              <tbody>
                {handoffs.map((h) => (
                  <tr
                    key={h.id}
                    className="border-b border-slate-100 align-top"
                  >
                    <td className="py-2 pr-4 whitespace-nowrap">
                      {new Date(h.created_at).toLocaleString()}
                    </td>
                    <td className="py-2 pr-4">{h.reason.replace(/_/g, ' ')}</td>
                    <td className="max-w-md py-2 pr-4">{h.summary}</td>
                    <td className="py-2 pr-4">
                      <Badge tone={h.status === 'open' ? 'warn' : 'done'}>
                        {h.status}
                      </Badge>
                    </td>
                    <td className="py-2 pr-4">
                      <Link
                        href={`/staff/conversations/${h.conversation_id}`}
                        className="text-brand-700 underline"
                      >
                        View
                      </Link>
                    </td>
                    <td className="py-2">
                      {h.status === 'open' ? (
                        <HandoffActions handoffId={h.id} />
                      ) : (
                        <span className="text-xs text-slate-500">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </section>

      <section>
        <h2 className="mb-3 text-base font-semibold">
          Bookings ({bookings.length})
        </h2>
        <Card className="overflow-x-auto">
          {bookings.length === 0 ? (
            <p className="text-sm text-slate-500">No bookings yet.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-4">Reference</th>
                  <th className="py-2 pr-4">Customer</th>
                  <th className="py-2 pr-4">Appliance</th>
                  <th className="py-2 pr-4">Visit</th>
                  <th className="py-2 pr-4">Technician</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2">Action</th>
                </tr>
              </thead>
              <tbody>
                {bookings.map((b) => (
                  <tr key={b.id} className="border-b border-slate-100">
                    <td className="py-2 pr-4 font-mono">{b.reference}</td>
                    <td className="py-2 pr-4">
                      {b.customer_name}
                      <div className="text-xs text-slate-500">
                        {b.address}, {b.neighbourhood}
                      </div>
                    </td>
                    <td className="py-2 pr-4">
                      {b.appliance} ({b.brand})
                      <div className="text-xs text-slate-500">{b.fault}</div>
                    </td>
                    <td className="py-2 pr-4 whitespace-nowrap">
                      {b.visit_date} {b.time_window}
                    </td>
                    <td className="py-2 pr-4">{b.technician}</td>
                    <td className="py-2 pr-4">
                      <Badge
                        tone={
                          b.status === 'requested'
                            ? 'open'
                            : b.status === 'confirmed'
                              ? 'done'
                              : 'warn'
                        }
                      >
                        {b.status}
                      </Badge>
                    </td>
                    <td className="py-2">
                      <BookingActions bookingId={b.id} status={b.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </section>

      <section>
        <h2 className="mb-3 text-base font-semibold">
          All conversations ({conversations.length})
        </h2>
        <Card className="overflow-x-auto">
          {conversations.length === 0 ? (
            <p className="text-sm text-slate-500">No conversations yet.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-4">Updated</th>
                  <th className="py-2 pr-4">Messages</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2">Transcript</th>
                </tr>
              </thead>
              <tbody>
                {conversations.map((c) => (
                  <tr key={c.id} className="border-b border-slate-100">
                    <td className="py-2 pr-4 whitespace-nowrap">
                      {new Date(c.updated_at).toLocaleString()}
                    </td>
                    <td className="py-2 pr-4">{c.message_count}</td>
                    <td className="py-2 pr-4">
                      <Badge tone={c.status === 'open' ? 'open' : 'done'}>
                        {c.status}
                      </Badge>
                    </td>
                    <td className="py-2">
                      <Link
                        href={`/staff/conversations/${c.id}`}
                        className="text-brand-700 underline"
                      >
                        View
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </section>
    </div>
  )
}

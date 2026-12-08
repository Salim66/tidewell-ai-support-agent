import { logoutAction } from '@/app/staff/actions'
import { Button } from '@/components/ui/Button'
import { requireStaff } from '@/lib/auth/session'
import {
  listBookings,
  listConversations,
  listHandoffs,
} from '@/lib/staff/dashboard'
import { StaffDashboard } from '@/views/staff/StaffDashboard'

export default async function StaffPage() {
  await requireStaff()
  const [conversations, handoffs, bookings] = await Promise.all([
    listConversations(),
    listHandoffs(),
    listBookings(),
  ])

  return (
    <main className="mx-auto max-w-5xl p-6">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-xl font-semibold">Tidewell office</h1>
        <form action={logoutAction}>
          <Button variant="secondary" type="submit">
            Sign out
          </Button>
        </form>
      </div>
      <StaffDashboard
        conversations={conversations}
        handoffs={handoffs}
        bookings={bookings}
      />
    </main>
  )
}

import { logoutAction } from '@/app/staff/actions'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { requireStaff } from '@/lib/auth/session'

// Placeholder until Milestone 6 renders views/staff/StaffDashboard here.
export default async function StaffPage() {
  await requireStaff()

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
      <Card>
        <p className="text-sm text-slate-600">
          Conversations, handoffs and bookings will appear here.
        </p>
      </Card>
    </main>
  )
}

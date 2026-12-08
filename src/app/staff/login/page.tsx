import { redirect } from 'next/navigation'
import { Card } from '@/components/ui/Card'
import { getStaffSession } from '@/lib/auth/session'
import { LoginForm } from '@/views/staff/LoginForm'

export default async function StaffLoginPage() {
  if (await getStaffSession()) redirect('/staff')

  return (
    <main className="mx-auto flex min-h-full max-w-sm flex-col justify-center p-6">
      <Card>
        <h1 className="mb-4 text-lg font-semibold">Tidewell office</h1>
        <LoginForm />
      </Card>
    </main>
  )
}

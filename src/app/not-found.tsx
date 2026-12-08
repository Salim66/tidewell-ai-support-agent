import Link from 'next/link'

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="text-xl font-semibold">Page not found</h1>
      <Link href="/" className="text-brand-700 underline">
        Back to the help chat
      </Link>
    </main>
  )
}

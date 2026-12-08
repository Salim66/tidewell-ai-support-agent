import { ChatView } from '@/views/chat/ChatView'

export default function HomePage() {
  return (
    <main className="mx-auto flex h-screen max-w-2xl flex-col gap-4 p-6">
      <header>
        <h1 className="text-lg font-semibold">
          Tidewell Appliance Repair — Help
        </h1>
        <p className="text-sm text-slate-600">
          Ask about prices, service areas, your order, or book a repair visit.
        </p>
      </header>
      <ChatView />
    </main>
  )
}

import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'Tidewell Appliance Repair — Help',
  description:
    'Ask about prices, service areas, your order, or book a repair visit.',
  robots: { index: false, follow: false },
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}

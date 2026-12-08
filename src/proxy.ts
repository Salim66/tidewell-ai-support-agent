import { NextResponse, type NextRequest } from 'next/server'
import { STAFF_COOKIE } from '@/lib/auth/constants'

/**
 * Optimistic gate for /staff: no cookie → login page. This is a convenience
 * only; every staff page, action and route handler validates the session
 * against the database itself (src/lib/auth/session.ts).
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  if (pathname === '/staff/login') return NextResponse.next()

  if (!request.cookies.has(STAFF_COOKIE)) {
    if (pathname.startsWith('/api/')) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    }
    return NextResponse.redirect(new URL('/staff/login', request.url))
  }
  return NextResponse.next()
}

export const config = {
  matcher: ['/staff/:path*', '/api/staff/:path*'],
}

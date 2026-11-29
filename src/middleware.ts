import { NextResponse, type NextRequest } from 'next/server'
import { getToken } from 'next-auth/jwt'

// Páginas y APIs personales del dueño (trading, hábitos, agenda, metas, finanzas personales, diario, Jarvis).
// Un miembro del equipo de la corporación nunca las ve.
const PERSONAL_PAGES = ['/trading', '/habitos', '/agenda', '/metas', '/finanzas', '/journal', '/dashboard']
const PERSONAL_API = ['/api/trades', '/api/habits', '/api/events', '/api/goals', '/api/finance', '/api/journal', '/api/checklist', '/api/daily-state', '/api/playbook', '/api/quick-notes', '/api/calendar', '/api/stats', '/api/assistant', '/api/user/members']
const PUBLIC_PAGES = ['/login', '/studio', '/_next', '/favicon.ico', '/manifest.json', '/sw.js']

const under = (path: string, list: string[]) => list.some((p) => path === p || path.startsWith(`${p}/`))

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl
  const isApi = pathname.startsWith('/api/')
  const token = await getToken({ req })

  if (isApi) {
    // Las APIs validan su propia sesión o secreto. Aquí solo se limita a los miembros del equipo.
    if (!token || !token.role || token.role === 'owner' || pathname.startsWith('/api/auth')) return NextResponse.next()
    if (under(pathname, PERSONAL_API)) return NextResponse.json({ error: 'Esta sección es personal del dueño' }, { status: 403 })
    if (token.role === 'viewer' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      return NextResponse.json({ error: 'Tu cuenta es de solo lectura' }, { status: 403 })
    }
    return NextResponse.next()
  }

  if (under(pathname, PUBLIC_PAGES)) return NextResponse.next()
  if (!token) {
    const url = req.nextUrl.clone()
    url.pathname = '/login'
    url.search = ''
    url.searchParams.set('callbackUrl', pathname)
    return NextResponse.redirect(url)
  }
  if (token.role && token.role !== 'owner' && under(pathname, PERSONAL_PAGES)) {
    const url = req.nextUrl.clone()
    url.pathname = '/command-center'
    url.search = ''
    return NextResponse.redirect(url)
  }
  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|manifest.json|sw.js).*)'],
}

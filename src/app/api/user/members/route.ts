import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import bcrypt from 'bcryptjs'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'

// Equipo de la corporación: solo el dueño agrega, cambia o quita personas.
const ROLES = ['admin', 'editor', 'viewer'] as const
type Role = (typeof ROLES)[number]

async function owner() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  if (session.user.role !== 'owner') return { error: NextResponse.json({ error: 'Solo el dueño administra el equipo' }, { status: 403 }) }
  return { id: session.user.id }
}

export async function GET() {
  const o = await owner()
  if ('error' in o) return o.error
  const rows = await prisma.workspaceMember.findMany({ where: { ownerId: o.id }, orderBy: { createdAt: 'asc' } })
  const users = await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, name: true, email: true } })
  return NextResponse.json({
    members: rows.map((r) => ({ id: r.id, role: r.role, createdAt: r.createdAt, name: users.find((u) => u.id === r.userId)?.name ?? '', email: users.find((u) => u.id === r.userId)?.email ?? '' })),
  })
}

export async function POST(req: NextRequest) {
  const o = await owner()
  if ('error' in o) return o.error
  const b = (await req.json().catch(() => ({}))) as { name?: string; email?: string; password?: string; role?: string }
  const name = (b.name ?? '').trim()
  const email = (b.email ?? '').toLowerCase().trim()
  const role = (b.role ?? 'editor') as Role
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: 'Escribe nombre y un correo válido' }, { status: 400 })
  if (!b.password || b.password.length < 8) return NextResponse.json({ error: 'La contraseña debe tener al menos 8 caracteres' }, { status: 400 })
  if (!ROLES.includes(role)) return NextResponse.json({ error: 'Rol no válido' }, { status: 400 })
  if (await prisma.user.findUnique({ where: { email } })) return NextResponse.json({ error: 'Ya existe una cuenta con ese correo' }, { status: 409 })
  const user = await prisma.user.create({ data: { name, email, passwordHash: await bcrypt.hash(b.password, 10) } })
  const m = await prisma.workspaceMember.create({ data: { ownerId: o.id, userId: user.id, role } })
  return NextResponse.json({ id: m.id, name, email, role })
}

export async function PATCH(req: NextRequest) {
  const o = await owner()
  if ('error' in o) return o.error
  const b = (await req.json().catch(() => ({}))) as { id?: string; role?: string; password?: string }
  const m = b.id ? await prisma.workspaceMember.findFirst({ where: { id: b.id, ownerId: o.id } }) : null
  if (!m) return NextResponse.json({ error: 'Miembro no encontrado' }, { status: 404 })
  if (b.role) {
    if (!ROLES.includes(b.role as Role)) return NextResponse.json({ error: 'Rol no válido' }, { status: 400 })
    await prisma.workspaceMember.update({ where: { id: m.id }, data: { role: b.role } })
  }
  if (b.password) {
    if (b.password.length < 8) return NextResponse.json({ error: 'La contraseña debe tener al menos 8 caracteres' }, { status: 400 })
    await prisma.user.update({ where: { id: m.userId }, data: { passwordHash: await bcrypt.hash(b.password, 10) } })
  }
  return NextResponse.json({ ok: true })
}

export async function DELETE(req: NextRequest) {
  const o = await owner()
  if ('error' in o) return o.error
  const id = new URL(req.url).searchParams.get('id') ?? ''
  const m = await prisma.workspaceMember.findFirst({ where: { id, ownerId: o.id } })
  if (!m) return NextResponse.json({ error: 'Miembro no encontrado' }, { status: 404 })
  await prisma.workspaceMember.delete({ where: { id: m.id } })
  await prisma.user.delete({ where: { id: m.userId } }).catch(() => {}) // la cuenta del miembro no tiene datos propios
  return NextResponse.json({ ok: true })
}

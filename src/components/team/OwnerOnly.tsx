'use client'

import { useSession } from 'next-auth/react'

/** Muestra su contenido solo al dueño: lo personal (Jarvis, notas rápidas, recordatorios) no es para el equipo. */
export function OwnerOnly({ children }: { children: React.ReactNode }) {
  const { data } = useSession()
  if (data?.user?.role && data.user.role !== 'owner') return null
  return <>{children}</>
}

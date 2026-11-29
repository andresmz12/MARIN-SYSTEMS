import 'next-auth'

declare module 'next-auth' {
  interface Session {
    user: {
      id: string
      email: string
      name: string
      /** Persona que inició sesión (id del dueño del espacio cuando es miembro del equipo: ver `id`). */
      actorId: string
      role: 'owner' | 'admin' | 'editor' | 'viewer'
    }
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    id?: string
    actorId?: string
    role?: string
  }
}

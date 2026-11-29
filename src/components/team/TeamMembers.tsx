'use client'

import { useCallback, useEffect, useState } from 'react'
import { useToast } from '@/components/ui/Toast'

interface Member { id: string; name: string; email: string; role: string }
const ROLE_LABEL: Record<string, string> = { admin: 'Administrador', editor: 'Editor', viewer: 'Solo ver' }
const ROLE_HELP: Record<string, string> = {
  admin: 'Trabaja todo lo de la corporación y puede aprobar y publicar.',
  editor: 'Crea, edita y aprueba contenido. No ve lo personal del dueño.',
  viewer: 'Solo mira: no puede aprobar, publicar ni cambiar nada.',
}

// Personas de la corporación con su propia cuenta. Solo el dueño la ve.
export function TeamMembers() {
  const { showToast } = useToast()
  const [members, setMembers] = useState<Member[] | null>(null)
  const [f, setF] = useState({ name: '', email: '', password: '', role: 'editor' })
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const r = await fetch('/api/user/members')
    if (r.ok) setMembers(((await r.json()) as { members: Member[] }).members)
  }, [])
  useEffect(() => { load() }, [load])

  async function add() {
    setBusy(true)
    try {
      const r = await fetch('/api/user/members', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(f) })
      const d = (await r.json().catch(() => ({}))) as { error?: string }
      if (!r.ok) { showToast(d.error ?? 'No se pudo agregar', 'error'); return }
      showToast('Persona agregada. Dale su correo y su contraseña.', 'success')
      setF({ name: '', email: '', password: '', role: 'editor' })
      await load()
    } finally { setBusy(false) }
  }
  async function setRole(id: string, role: string) {
    const r = await fetch('/api/user/members', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, role }) })
    if (r.ok) { showToast('Rol cambiado', 'success'); load() } else showToast('No se pudo cambiar', 'error')
  }
  async function remove(m: Member) {
    if (!confirm(`¿Quitar a ${m.name}? Ya no podrá entrar.`)) return
    const r = await fetch(`/api/user/members?id=${m.id}`, { method: 'DELETE' })
    if (r.ok) { showToast('Persona quitada', 'success'); load() } else showToast('No se pudo quitar', 'error')
  }

  return (
    <section className="card space-y-4">
      <h2 className="text-base font-semibold text-white border-b border-[#2a2a2a] pb-3">Equipo de la corporación</h2>
      <p className="text-xs text-gray-500">Cada persona entra con su propio correo y contraseña. Ven y trabajan lo de la corporación (empresas, agentes, Command Center, reuniones); nunca ven tu trading, hábitos, agenda ni finanzas personales.</p>
      {members === null ? <p className="text-sm text-gray-500">Cargando…</p> : members.length === 0 ? (
        <p className="text-sm text-gray-500">Todavía no hay nadie más. Agrega a la primera persona abajo.</p>
      ) : (
        <ul className="space-y-2">
          {members.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-[#2a2a2a] px-3 py-2">
              <div className="min-w-[160px] flex-1"><p className="text-sm text-gray-200">{m.name}</p><p className="text-xs text-gray-500">{m.email}</p></div>
              <select value={m.role} onChange={(e) => setRole(m.id, e.target.value)} className="input !w-auto !py-1 text-xs" title={ROLE_HELP[m.role]}>
                {Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <button onClick={() => remove(m)} className="text-xs text-red-400 hover:text-red-300">Quitar</button>
            </li>
          ))}
        </ul>
      )}
      <div className="space-y-2 border-t border-[#2a2a2a] pt-3">
        <p className="text-sm font-medium text-gray-300">Agregar persona</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <input className="input" placeholder="Nombre" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <input className="input" type="email" placeholder="Correo" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          <input className="input" type="text" placeholder="Contraseña (mínimo 8)" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
          <select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
            {Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <p className="text-xs text-gray-500">{ROLE_HELP[f.role]}</p>
        <button onClick={add} disabled={busy || !f.name.trim() || !f.email.trim() || f.password.length < 8} className="btn-primary disabled:opacity-50">{busy ? 'Agregando…' : 'Agregar'}</button>
      </div>
    </section>
  )
}

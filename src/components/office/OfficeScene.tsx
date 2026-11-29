'use client'

import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import * as THREE from 'three'
import type { AgentStatus, OfficeAgent, OfficeDepartment } from '@/lib/office'
import { animatePerson, buildPerson, specFor, type Person, type PersonPose } from './person'
import { DJ_LINES, PAIR_LINES, PARTY_LINES, SELFIE_LINES, TIPSY_LINES, TOAST_LINES, isPartyTime } from './party'
import { NavGrid, inRect, type Pt, type Rect } from './navigation'

export interface CeoStats {
  pending: number
  problems: number
  working: number
}

interface Props {
  departments: OfficeDepartment[]
  /** 'all' encuadra el piso entero; un id de departamento o 'ceo' acerca la cámara a esa zona. */
  focus: string
  /** Id de un agente o 'ceo'. */
  selectedId: string | null
  statusOf: (agentId: string) => AgentStatus
  /** Hora del reloj (real o de la demostración), en minutos desde 00:00. */
  minutes: number
  /** Fiesta a pedido (botón "Hora de fiesta"): la disco se abre y todos van a bailar a cualquier hora. */
  party?: boolean
  /** Oculta los nombres sobre cada persona (para grabar o presentar). */
  hideNames?: boolean
  /** Modo recorrido: cámara en primera persona (W A S D / flechas / joystick) para caminar por la oficina. */
  walk?: boolean
  /** Modo ligero: menos efectos y sin sombras, para celulares y equipos lentos. */
  lite?: boolean
  onExitWalk?: () => void
  /** Ver por los ojos de un agente (id): la cámara lo sigue mientras camina, trabaja o baila. */
  followId?: string | null
  onFollowStep?: (dir: 1 | -1) => void
  ceo: CeoStats
  onSelect: (id: string, departmentId: string | null) => void
  /** Cierra la tarjeta del agente elegido. */
  onClose: () => void
}

// ───────────────────────── Distribución ─────────────────────────
const DESK_DX = 3.0
const DESK_DZ = 3.8
const ZONE_GAP = 2.6
const CEO_W = 9.6
const CEO_D = 6.4
const PLATFORM_H = 0.35
/** Tamaño reservado para la sala de descanso. */
const LOUNGE_W = 17
const LOUNGE_D = 12.6
/** Ancho reservado para la discoteca, a la izquierda de la sala de descanso. */
const DISCO_W = 25
/** Fondo reservado para la discoteca (más profunda que la sala de descanso). */
const DISCO_D = 17.5

interface ZonePlan {
  dept: OfficeDepartment
  cx: number
  cz: number
  w: number
  d: number
  desks: { agent: OfficeAgent; x: number; z: number }[]
}
interface Plan {
  zones: ZonePlan[]
  ceo: { x: number; z: number }
  floor: { minX: number; maxX: number; minZ: number; maxZ: number }
}

/** Reparte los departamentos en dos columnas sobre un mismo piso abierto y pone al CEO en una plataforma aparte. */
export function planOffice(depts: OfficeDepartment[]): Plan {
  const sizes = depts.map((d) => {
    const n = d.agents.length
    const cols = n <= 3 ? Math.max(1, n) : n <= 6 ? 3 : 4
    const rows = Math.ceil(n / cols)
    return { cols, rows, w: cols * DESK_DX + 2.6, d: rows * DESK_DZ + 1.4 }
  })
  const nCols = depts.length <= 1 ? 1 : 2
  const colW = Array.from({ length: nCols }, () => 0)
  const colH = Array.from({ length: nCols }, () => 0)
  const colOf = depts.map((_, i) => {
    const c = nCols === 1 ? 0 : colH[0] <= colH[1] ? 0 : 1
    colW[c] = Math.max(colW[c], sizes[i].w)
    colH[c] += sizes[i].d + ZONE_GAP
    return c
  })
  const colX: number[] = []
  let x = 0
  colW.forEach((w) => { colX.push(x + w / 2); x += w + ZONE_GAP })
  const total = x - ZONE_GAP
  const cursor = Array.from({ length: nCols }, () => 0)
  const zones: ZonePlan[] = depts.map((dept, i) => {
    const c = colOf[i]
    const s = sizes[i]
    const cx = colX[c] - total / 2
    const cz = cursor[c] + s.d / 2
    cursor[c] += s.d + ZONE_GAP
    const desks = dept.agents.map((agent, k) => {
      const r = Math.floor(k / s.cols)
      const inRow = Math.min(s.cols, dept.agents.length - r * s.cols)
      const col = k % s.cols
      return { agent, x: cx + (col - (inRow - 1) / 2) * DESK_DX, z: cz - s.d / 2 + 1.5 + r * DESK_DZ }
    })
    return { dept, cx, cz, w: s.w, d: s.d, desks }
  })
  const maxZ = Math.max(0, ...zones.map((z) => z.cz + z.d / 2))
  const maxX = Math.max(CEO_W / 2, ...zones.map((z) => z.cx + z.w / 2))
  const minX = Math.min(-CEO_W / 2, ...zones.map((z) => z.cx - z.w / 2))
  const ceo = { x: maxX - CEO_W / 2, z: maxZ + 1.8 + CEO_D / 2 }
  // La discoteca y la sala de descanso (TV, juegos y bar) ocupan el fondo, a la izquierda de la oficina del CEO: si no cabe, el piso crece.
  const ceoLeft = ceo.x - CEO_W / 2 - 0.8
  const floorMinX = Math.min(minX - 2.2, ceoLeft - LOUNGE_W - 1.2) - DISCO_W
  const floorMaxZ = Math.max(ceo.z + CEO_D / 2 + 1.6, maxZ + Math.max(LOUNGE_D, DISCO_D) + 1.0)
  return {
    zones,
    ceo,
    floor: { minX: floorMinX, maxX: maxX + 2.2, minZ: -2.2, maxZ: floorMaxZ },
  }
}

// ───────────────────────── Utilidades 3D ─────────────────────────
const hex = (s: string) => parseInt(s.replace('#', ''), 16)
/** Coloca un objeto en (x, y, z) y lo devuelve. */
const at = <T extends THREE.Object3D>(o: T, x: number, y: number, z: number): T => { o.position.set(x, y, z); return o }
const mat = (c: number, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.78, metalness: 0.04, ...o })
function box(w: number, h: number, d: number, c: number, o: THREE.MeshStandardMaterialParameters = {}) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(c, o))
  m.castShadow = true
  m.receiveShadow = true
  return m
}
function put<T extends THREE.Object3D>(o: T, x: number, y: number, z: number, parent?: THREE.Object3D): T {
  o.position.set(x, y, z)
  parent?.add(o)
  return o
}
/** Mezcla un color con blanco: para las alfombras suaves de cada área. */
const soft = (c: number, k: number) => new THREE.Color(c).lerp(new THREE.Color(0xffffff), k).getHex()
const deep = (c: number, k: number) => new THREE.Color(c).multiplyScalar(k).getHex()

function textSprite(text: string, color: string, size = 84) {
  const c = document.createElement('canvas')
  c.width = 128
  c.height = 128
  const g = c.getContext('2d')
  if (g) {
    g.font = `800 ${size}px sans-serif`
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillStyle = color
    g.fillText(text, 64, 70)
  }
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }))
  s.scale.set(0.8, 0.8, 1)
  return s
}
function floorTexture(repX: number, repY: number) {
  const c = document.createElement('canvas')
  c.width = 512
  c.height = 512
  const g = c.getContext('2d')
  if (g) {
    // Tablones de roble claro con vetas, juntas desfasadas y un tono ligeramente distinto en cada uno.
    const rows = 8
    const ph = 512 / rows
    let seed = 7
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
    for (let r = 0; r < rows; r++) {
      let x = -rnd() * 220
      while (x < 512) {
        const len = 200 + rnd() * 170
        const tone = 0.93 + rnd() * 0.12
        const base = [196 * tone, 168 * tone, 132 * tone].map((v) => Math.min(255, Math.round(v)))
        g.fillStyle = `rgb(${base[0]},${base[1]},${base[2]})`
        g.fillRect(x, r * ph, len, ph)
        // vetas
        for (let k = 0; k < 7; k++) {
          g.strokeStyle = `rgba(120,88,52,${0.05 + rnd() * 0.07})`
          g.lineWidth = 1
          const yy = r * ph + 4 + rnd() * (ph - 8)
          g.beginPath()
          g.moveTo(x + 2, yy)
          g.bezierCurveTo(x + len * 0.3, yy + (rnd() - 0.5) * 6, x + len * 0.7, yy + (rnd() - 0.5) * 6, x + len - 2, yy + (rnd() - 0.5) * 3)
          g.stroke()
        }
        g.strokeStyle = 'rgba(90,64,36,0.28)'
        g.lineWidth = 1.5
        g.strokeRect(x, r * ph, len, ph)
        x += len
      }
    }
  }
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.repeat.set(repX, repY)
  return t
}

/** Sombra suave bajo los muebles: los apoya en el piso y le da profundidad a la escena. */
let blobTex: THREE.CanvasTexture | null = null
function contactShadow(w: number, d: number, x: number, z: number, parent: THREE.Object3D, opacity = 0.32) {
  if (!blobTex) {
    const c = document.createElement('canvas')
    c.width = 128
    c.height = 128
    const g = c.getContext('2d')
    if (g) {
      const grad = g.createRadialGradient(64, 64, 8, 64, 64, 62)
      grad.addColorStop(0, 'rgba(40,30,20,0.85)')
      grad.addColorStop(0.65, 'rgba(40,30,20,0.35)')
      grad.addColorStop(1, 'rgba(40,30,20,0)')
      g.fillStyle = grad
      g.fillRect(0, 0, 128, 128)
    }
    blobTex = new THREE.CanvasTexture(c)
  }
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, opacity, depthWrite: false }))
  m.rotation.x = -Math.PI / 2
  put(m, x, 0.024, z, parent)
  return m
}

function plant(x: number, z: number, parent: THREE.Object3D, s = 1) {
  const g = new THREE.Group()
  put(new THREE.Mesh(new THREE.CylinderGeometry(0.22 * s, 0.17 * s, 0.38 * s, 12), mat(0xc2754a)), 0, 0.19 * s, 0, g)
  ;[[0, 0.62, 0, 0.3], [0.15, 0.85, 0.05, 0.22], [-0.14, 0.78, -0.06, 0.24]].forEach((p) => {
    const l = new THREE.Mesh(new THREE.SphereGeometry(p[3] * s, 12, 10), mat(0x3f9b5a))
    l.castShadow = true
    put(l, p[0] * s, p[1] * s, p[2] * s, g)
  })
  g.position.set(x, 0, z)
  parent.add(g)
  contactShadow(0.95 * s, 0.95 * s, x, z, parent, 0.3)
}

// ───────────────────────── Escritorio con su persona ─────────────────────────
/** Un viaje a pie: se levanta, camina, espera un rato, regresa y se sienta. */
interface Move {
  kind: 'coffee' | 'deliver' | 'help' | 'rest' | 'wake'
  stage: 'stand' | 'out' | 'wait' | 'back' | 'sit' | 'settle' | 'rest'
  path: Pt[]
  i: number
  t: number
  wait: number
  /** Hacia dónde mira al llegar (radianes, 0 = hacia +z). */
  face: number
  /** Descanso: asiento del salón y punto desde donde se acomoda. */
  seat?: number
  /** Segundos caminando hacia su lugar (si se pasa de la raya, aparece directo). */
  age?: number
  from?: Pt
}

interface LoungeSeat { x: number; z: number; face: number; approach: Pt; by?: string; /** De pie jugando ping-pong, no sentado. */ play?: boolean; /** Altura del asiento respecto a una silla normal (puf = más bajo). */ y?: number; /** Lugares de la discoteca: solo se usan durante la fiesta. */ zone?: 'disco'; dj?: boolean; drink?: boolean; sit?: boolean; stool?: boolean; pair?: boolean }

interface Actor {
  id: string
  deptId: string
  a: OfficeAgent
  wrap: THREE.Group
  seat: THREE.Group
  mv?: Move
  heading: number
  person: Person
  screen: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>
  zz: THREE.Sprite
  ex: THREE.Sprite
  zl?: THREE.Sprite
  ghost: boolean
}

// Teclado con teclas (una sola textura compartida)
let keyboardTex: THREE.CanvasTexture | null = null
function keyboardTexture(): THREE.CanvasTexture {
  if (keyboardTex) return keyboardTex
  const cv = document.createElement('canvas')
  cv.width = 256
  cv.height = 96
  const g = cv.getContext('2d')
  if (g) {
    g.fillStyle = '#2b2f3a'
    g.fillRect(0, 0, 256, 96)
    g.fillStyle = '#e9ecf1'
    for (let r = 0; r < 5; r++) for (let c = 0; c < 15; c++) g.fillRect(6 + c * 16.2, 6 + r * 17.4, 13.5, 14)
  }
  keyboardTex = new THREE.CanvasTexture(cv)
  return keyboardTex
}

/** Placa con el nombre y el cargo, pegada al frente del escritorio. */
function nameplate(name: string, role: string, accent: number): THREE.Mesh {
  const cv = document.createElement('canvas')
  cv.width = 512
  cv.height = 160
  const g = cv.getContext('2d')
  if (g) {
    g.fillStyle = '#ffffff'
    g.fillRect(0, 0, 512, 160)
    g.fillStyle = `#${accent.toString(16).padStart(6, '0')}`
    g.fillRect(0, 0, 18, 160)
    g.fillStyle = '#1f2937'
    g.textBaseline = 'middle'
    let size = 68
    g.font = `800 ${size}px system-ui, sans-serif`
    while (g.measureText(name).width > 440 && size > 30) { size -= 4; g.font = `800 ${size}px system-ui, sans-serif` }
    g.fillText(name, 40, 62)
    g.fillStyle = '#6b7280'
    g.font = '600 34px system-ui, sans-serif'
    g.fillText(role.length > 26 ? `${role.slice(0, 25)}…` : role, 40, 124)
  }
  const m = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.194), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv) }))
  m.rotation.y = Math.PI
  return m
}

function buildDesk(a: OfficeAgent, x: number, z: number, deptId: string, accent: number): Actor {
  const ghost = a.status === 'ghost'
  let hv = 7
  for (let i = 0; i < a.id.length; i++) hv = (hv * 31 + a.id.charCodeAt(i)) >>> 0
  const desk = new THREE.Group()
  const wood = 0xe3d2b3
  const metal = 0x8d95a3
  // Cubierta con borde, pedestal de cajones, patas metálicas y panel frontal con el nombre
  put(box(2.0, 0.06, 1.0, wood), 0, 0.81, 0, desk)
  put(box(2.04, 0.02, 1.04, 0xc9b48c), 0, 0.77, 0, desk)
  put(box(0.52, 0.66, 0.84, 0xf1ede4), -0.72, 0.43, 0.05, desk)
  ;[0.62, 0.43, 0.24].forEach((yy) => {
    put(box(0.46, 0.17, 0.015, 0xe6e0d2), -0.72, yy, 0.485, desk)
    put(box(0.14, 0.02, 0.02, metal), -0.72, yy + 0.04, 0.5, desk)
  })
  ;[[0.95, -0.44], [0.95, 0.44]].forEach((p) => put(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.78, 8), mat(metal, { metalness: 0.5 })), p[0], 0.39, p[1], desk))
  put(box(0.05, 0.05, 0.9, metal), 0.95, 0.06, 0, desk)
  put(box(1.35, 0.46, 0.03, 0xf4f1ea), 0.28, 0.54, -0.46, desk)
  const plate = nameplate(a.name, a.role, accent)
  put(plate, 0.28, 0.56, -0.48, desk)

  // Pantallas: doble, una con laptop al lado, o una grande
  const variant = hv % 3
  const screen = box(0.92, 0.55, 0.05, 0x14171d, { emissive: new THREE.Color(0x000000), emissiveIntensity: 1 }) as THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>
  const mainX = variant === 0 ? -0.3 : 0.05
  put(box(0.24, 0.02, 0.16, 0x2a2e38), mainX, 0.85, -0.3, desk)
  put(box(0.05, 0.2, 0.05, 0x2a2e38), mainX, 0.95, -0.3, desk)
  put(box(0.97, 0.6, 0.04, 0x1a1d24), mainX, 1.3, -0.33, desk)
  put(screen, mainX, 1.3, -0.3, desk)
  if (variant === 0) {
    put(box(0.24, 0.02, 0.16, 0x2a2e38), 0.7, 0.85, -0.3, desk)
    put(box(0.05, 0.2, 0.05, 0x2a2e38), 0.7, 0.95, -0.3, desk)
    const m2 = box(0.74, 0.46, 0.04, 0x1a1d24)
    m2.rotation.y = 0.25
    put(m2, 0.7, 1.24, -0.3, desk)
    const s2 = box(0.68, 0.4, 0.02, 0x0f2438, { emissive: new THREE.Color(0x1d4f8a), emissiveIntensity: 0.35 })
    s2.rotation.y = 0.25
    put(s2, 0.7 + Math.sin(0.25) * -0.025, 1.24, -0.275, desk)
  } else if (variant === 1) {
    // Laptop abierta a un lado
    put(box(0.5, 0.02, 0.34, 0xc3c8d0), 0.68, 0.84, 0.0, desk)
    const lid = box(0.5, 0.32, 0.015, 0xaab0ba)
    lid.rotation.x = -0.25
    put(lid, 0.68, 1.0, -0.16, desk)
    put(box(0.44, 0.26, 0.01, 0x123a5a, { emissive: new THREE.Color(0x2b78c2), emissiveIntensity: 0.3 }), 0.68, 1.0, -0.153, desk)
  } else {
    // Tablet en soporte y libreta
    put(box(0.2, 0.02, 0.15, 0x3a3f4a), 0.7, 0.84, -0.1, desk)
    const tb = box(0.3, 0.22, 0.015, 0x20242c, { emissive: new THREE.Color(0x4a8cff), emissiveIntensity: 0.25 })
    tb.rotation.x = -0.3
    put(tb, 0.7, 0.96, -0.14, desk)
  }
  // Teclado, mouse y tapete
  put(box(0.7, 0.006, 0.28, 0x30343f), mainX, 0.842, 0.2, desk)
  const kb = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.02, 0.16), new THREE.MeshStandardMaterial({ map: keyboardTexture(), roughness: 0.6 }))
  put(kb, mainX - 0.03, 0.86, 0.2, desk)
  const mouse = new THREE.Mesh(new THREE.SphereGeometry(0.04, 10, 8), mat(0xeef0f4))
  mouse.scale.set(0.7, 0.45, 1)
  put(mouse, mainX + 0.3, 0.862, 0.2, desk)
  // Lámpara de escritorio articulada
  put(new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.02, 12), mat(0x2a2e38)), -0.9, 0.85, -0.3, desk)
  const arm1 = box(0.02, 0.34, 0.02, 0x2a2e38)
  arm1.rotation.z = 0.2
  put(arm1, -0.86, 1.03, -0.3, desk)
  const arm2 = box(0.02, 0.3, 0.02, 0x2a2e38)
  arm2.rotation.z = -1.0
  put(arm2, -0.72, 1.24, -0.3, desk)
  put(new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.1, 12, 1, true), mat(0xd6b35a, { side: THREE.DoubleSide, emissive: new THREE.Color(0xffe9a8), emissiveIntensity: 0.25 })), -0.6, 1.3, -0.3, desk)
  // Objetos personales: cada quien tiene los suyos
  const bits = [hv % 6, (hv >>> 3) % 6, (hv >>> 6) % 6]
  const put1 = (k: number, px: number, pz: number) => {
    if (k === 0) { // planta suculenta
      put(new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.045, 0.08, 10), mat(0xc77b52)), px, 0.88, pz, desk)
      put(new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), mat(0x4f9e5f)), px, 0.97, pz, desk)
    } else if (k === 1) { // portarretrato
      const fr = box(0.16, 0.2, 0.015, 0x6b4a2b)
      fr.rotation.x = -0.2
      put(fr, px, 0.93, pz, desk)
      put(box(0.12, 0.16, 0.016, [0xf2b8a2, 0x9ec5e8, 0xbfe3b4][hv % 3]), px, 0.93, pz + 0.004, desk)
    } else if (k === 2) { // audífonos sobre el escritorio
      put(new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.012, 6, 14, Math.PI), mat(0x20242c)), px, 0.92, pz, desk)
      ;[-0.075, 0.075].forEach((dx) => put(new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.03, 10), mat(0x2f6fe4)), px + dx, 0.88, pz, desk))
    } else if (k === 3) { // pila de libros
      ;[0x3d6bb3, 0xc0503a, 0x4f9e5f].forEach((c, i) => put(box(0.22 - i * 0.02, 0.035, 0.16, c), px, 0.85 + i * 0.036, pz, desk))
    } else if (k === 4) { // vaso con bolígrafos
      put(new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.09, 10), mat(0x374151)), px, 0.885, pz, desk)
      ;[0xe5484d, 0x2f6fe4, 0xf2b84b].forEach((c, i) => { const pn = box(0.008, 0.07, 0.008, c); pn.rotation.z = (i - 1) * 0.25; put(pn, px + (i - 1) * 0.015, 0.95, pz, desk) })
    } else { // taza de café
      put(new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.04, 0.1, 10), mat([0xffffff, 0xf2b84b, 0xe5484d][hv % 3])), px, 0.89, pz, desk)
      put(new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.007, 6, 10), mat(0xeeeeee)), px + 0.05, 0.89, pz, desk)
    }
  }
  put1(bits[0], 0.9, 0.0)
  put1(bits[1], -0.35, 0.05)
  if (bits[2] !== bits[0] && bits[2] !== bits[1]) put1(bits[2], 0.92, 0.3)
  // Notas adhesivas en el borde del monitor y libreta con bolígrafo
  ;[0xfff176, 0xff8a80, 0x80d8ff].forEach((c, i) => put(box(0.07, 0.07, 0.004, c), mainX + 0.5 + (i % 2) * 0.02, 1.15 + i * 0.09, -0.355, desk))
  put(box(0.3, 0.012, 0.22, 0xf6efe0), mainX - 0.5, 0.848, 0.15, desk)
  put(box(0.14, 0.006, 0.006, 0x2f6fe4), mainX - 0.42, 0.858, 0.12, desk)
  // Teléfono de escritorio
  put(box(0.14, 0.04, 0.11, 0x22252d), -0.35, 0.86, -0.25, desk)

  // Silla ergonómica: asiento y respaldo acolchados, cabecero, brazos, pistón y base de cinco puntas con ruedas
  const chairColor = deep(accent, 0.78)
  put(box(0.56, 0.08, 0.54, chairColor), 0, 0.52, 0.95, desk)
  put(box(0.5, 0.05, 0.5, 0x2a2e38), 0, 0.47, 0.95, desk)
  put(box(0.5, 0.46, 0.08, chairColor), 0, 0.82, 1.24, desk)
  put(box(0.3, 0.14, 0.06, deep(accent, 0.66)), 0, 1.13, 1.25, desk)
  put(box(0.52, 0.12, 0.1, 0x2a2e38), 0, 0.6, 1.22, desk)
  ;[-0.31, 0.31].forEach((ax) => {
    put(box(0.04, 0.2, 0.04, 0x2a2e38), ax, 0.62, 0.96, desk)
    put(box(0.07, 0.03, 0.26, 0x2a2e38), ax, 0.73, 0.98, desk)
  })
  put(new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.34, 8), mat(0x6b7280, { metalness: 0.5 })), 0, 0.28, 0.95, desk)
  for (let k = 0; k < 5; k++) {
    const ang = (k / 5) * Math.PI * 2
    const sp = box(0.3, 0.03, 0.05, 0x2a2e38)
    sp.position.set(Math.cos(ang) * 0.15, 0.08, 0.95 + Math.sin(ang) * 0.15)
    sp.rotation.y = -ang
    desk.add(sp)
    const wh = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.04, 8), mat(0x15171c))
    wh.rotation.z = Math.PI / 2
    wh.rotation.y = -ang + Math.PI / 2
    put(wh, Math.cos(ang) * 0.3, 0.035, 0.95 + Math.sin(ang) * 0.3, desk)
  }
  // Torre de PC debajo, para algunos
  if (hv % 2 === 0) put(box(0.2, 0.42, 0.42, 0x2b2f3a), 0.55, 0.23, -0.1, desk)

  contactShadow(2.9, 2.6, 0, 0.55, desk, 0.34)
  const seat = new THREE.Group()
  seat.position.set(0, 0, 0.95)
  seat.rotation.y = Math.PI // mira hacia el monitor
  desk.add(seat)
  const person = buildPerson(specFor(a.id, hex(a.color), ghost, a.name), (a.id.length * 7) % 13)
  person.group.scale.multiplyScalar(1.15)
  seat.add(person.group)

  const zz = put(textSprite('z', '#7f8aa3'), 0.25, 1.95, 0.95, desk)
  const ex = put(textSprite('!', '#e5484d'), 0, 2.15, 0.95, desk)
  ex.visible = false
  const wrap = new THREE.Group()
  wrap.add(desk)
  wrap.position.set(x, 0, z)
  return { id: a.id, deptId, a, wrap, seat, heading: Math.PI, person, screen, zz, ex, ghost }
}

// ───────────────────────── Componente ─────────────────────────
export function OfficeScene({ departments, focus, selectedId, statusOf, minutes, party = false, hideNames = false, walk = false, lite = false, onExitWalk, followId = null, onFollowStep, ceo, onSelect, onClose }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const labelRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const popRef = useRef<HTMLDivElement>(null)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const live = useRef({ statusOf, minutes, selectedId, focus, ceo, party, walk, hideNames, followId, lite })
  live.current = { statusOf, minutes, selectedId, focus, ceo, party, walk, hideNames, followId, lite }
  const stepRef = useRef(onFollowStep)
  stepRef.current = onFollowStep
  const exitRef = useRef(onExitWalk)
  exitRef.current = onExitWalk
  // Recorrido: joystick en pantalla (celular) y texto de a quién estás mirando
  const joyRef = useRef({ x: 0, y: 0 })
  const padRef = useRef<HTMLDivElement>(null)
  const knobRef = useRef<HTMLDivElement>(null)
  const lookRef = useRef<HTMLDivElement>(null)
  const moveJoy = (e: ReactPointerEvent<HTMLDivElement>) => {
    const pad = padRef.current
    if (!pad) return
    const r = pad.getBoundingClientRect()
    const R = r.width / 2
    let dx = e.clientX - (r.left + R)
    let dy = e.clientY - (r.top + R)
    const l = Math.hypot(dx, dy)
    if (l > R) { dx = (dx / l) * R; dy = (dy / l) * R }
    joyRef.current = { x: dx / R, y: -dy / R }
    if (knobRef.current) knobRef.current.style.transform = `translate(${dx}px, ${dy}px)`
  }
  const stopJoy = () => {
    joyRef.current = { x: 0, y: 0 }
    if (knobRef.current) knobRef.current.style.transform = 'translate(0px, 0px)'
  }
  const selectRef = useRef(onSelect)
  selectRef.current = onSelect
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  // La escena se reconstruye solo si cambia la estructura (zonas y agentes), no por el estado.
  const structure = departments.map((d) => `${d.id}:${d.name}:${d.accent}:${d.agents.map((a) => `${a.id}${a.name}${a.status === 'ghost' ? 'g' : ''}${a.color}`).join(',')}`).join('|')

  useEffect(() => {
    const host = hostRef.current
    const canvas = canvasRef.current
    if (!host || !canvas) return

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    // Mapa de entorno con paneles de colores: la bola disco, la pista y los metales reflejan las luces de la fiesta
    const envScene = new THREE.Scene()
    envScene.background = new THREE.Color(0x120a24)
    ;([[0xff3df0, 0, 6, -10], [0x3dd9ff, 10, 4, 0], [0xffe14d, -10, 4, 2], [0xffffff, 0, 12, 0], [0x7cff6b, 4, 3, 10], [0xb58cff, -6, 5, -8]] as [number, number, number, number][]).forEach(([c, x, y, z]) => {
      const pm = new THREE.Mesh(new THREE.PlaneGeometry(8, 5), new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide }))
      pm.position.set(x, y, z)
      pm.lookAt(0, 0, 0)
      envScene.add(pm)
    })
    const pmrem = new THREE.PMREMGenerator(renderer)
    const envTex = pmrem.fromScene(envScene, 0.04).texture
    pmrem.dispose()
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0xdfe9f2)
    const bgDay = new THREE.Color(0xdfe9f2)
    const bgNight = new THREE.Color(0x1d1736)
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 250)
    // Recorrido en primera persona: cámara a la altura de los ojos
    const fpCam = new THREE.PerspectiveCamera(72, 1.6, 0.1, 300)
    const hemi = new THREE.HemisphereLight(0xffffff, 0xcdd5e0, 0.8)
    scene.add(hemi)
    const sun = new THREE.DirectionalLight(0xfff4e0, 0.75)
    sun.position.set(-14, 26, -10)
    sun.castShadow = true
    sun.shadow.mapSize.set(2048, 2048)
    Object.assign(sun.shadow.camera, { left: -34, right: 34, top: 34, bottom: -34, near: 1, far: 90 })
    scene.add(sun)

    const plan = planOffice(departments)
    const { floor } = plan
    const fw = floor.maxX - floor.minX
    const fd = floor.maxZ - floor.minZ
    const fcx = (floor.minX + floor.maxX) / 2
    const fcz = (floor.minZ + floor.maxZ) / 2
    const root = new THREE.Group()
    scene.add(root)

    // Piso cálido y paredes del fondo con ventanales (un solo espacio abierto)
    const floorMesh = new THREE.Mesh(new THREE.BoxGeometry(fw, 0.3, fd), new THREE.MeshStandardMaterial({ map: floorTexture(fw / 4.2, fd / 4.2), roughness: 0.62 }))
    floorMesh.receiveShadow = true
    put(floorMesh, fcx, -0.15, fcz, root)
    const wallColor = 0xf3f0e9
    const WALL_H = 6.4
    put(box(fw, WALL_H, 0.2, wallColor), fcx, WALL_H / 2, floor.maxZ, root) // pared del fondo
    put(box(0.2, WALL_H, fd, wallColor), floor.maxX, WALL_H / 2, fcz, root) // pared derecha
    // Solo en el recorrido: techo con luces y las dos paredes que de arriba se dejan abiertas
    const walkGroup = new THREE.Group()
    walkGroup.visible = false
    root.add(walkGroup)
    const ceilingMesh = new THREE.Mesh(new THREE.PlaneGeometry(fw, fd), new THREE.MeshBasicMaterial({ color: 0xd9d5cb }))
    ceilingMesh.rotation.x = Math.PI / 2
    put(ceilingMesh, fcx, WALL_H, fcz, walkGroup)
    const panelGeo = new THREE.BoxGeometry(2.6, 0.06, 1.0)
    const panelMat = new THREE.MeshBasicMaterial({ color: 0xfffbe8 })
    for (let px0 = floor.minX + 3; px0 < floor.maxX - 1; px0 += 6) {
      for (let pz0 = floor.minZ + 3; pz0 < floor.maxZ - 1; pz0 += 6) put(new THREE.Mesh(panelGeo, panelMat), px0, WALL_H - 0.05, pz0, walkGroup)
    }
    put(box(0.2, WALL_H, fd, wallColor), floor.minX, WALL_H / 2, fcz, walkGroup) // pared izquierda
    put(box(fw, WALL_H, 0.2, wallColor), fcx, WALL_H / 2, floor.minZ, walkGroup) // pared del frente
    put(box(0.2, 1.0, fd, 0xe7dccb), floor.minX + 0.14, 0.5, fcz, walkGroup)
    put(box(fw, 1.0, 0.2, 0xe7dccb), fcx, 0.5, floor.minZ + 0.14, walkGroup)
    // Letrero con el nombre de la corporación, sobre los ventanales
    const signCv = document.createElement('canvas')
    signCv.width = 1400
    signCv.height = 260
    const sg = signCv.getContext('2d')
    if (sg) {
      sg.clearRect(0, 0, 1400, 260)
      sg.fillStyle = '#2f3b5c'
      sg.font = '800 150px system-ui, -apple-system, sans-serif'
      sg.textBaseline = 'middle'
      sg.fillText('Corporación ISM Consulting', 10, 120, 1380)
      sg.fillStyle = '#b8863b'
      sg.fillRect(14, 218, 520, 10)
    }
    const signTex = new THREE.CanvasTexture(signCv)
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9.4, 1.75), new THREE.MeshBasicMaterial({ map: signTex, transparent: true }))
    sign.rotation.y = Math.PI
    put(sign, floor.minX + fw * 0.34, 5.0, floor.maxZ - 0.12, root)
    const glass = new THREE.MeshBasicMaterial({ color: 0xcfe6f7, transparent: true, opacity: 0.4, depthWrite: false })
    const winFrame = (w: number, h: number, d: number) => box(w, h, d, 0xffffff)
    const backWins = Math.max(2, Math.floor(fw / 4.6))
    for (let i = 0; i < backWins; i++) {
      const wx = floor.minX + ((i + 0.5) * fw) / backWins
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 2.0), glass)
      pane.rotation.y = Math.PI
      put(pane, wx, 2.2, floor.maxZ - 0.11, root)
      put(winFrame(3.0, 0.1, 0.12), wx, 3.25, floor.maxZ - 0.1, root)
      put(winFrame(3.0, 0.1, 0.12), wx, 1.15, floor.maxZ - 0.1, root)
      put(winFrame(0.08, 2.1, 0.12), wx, 2.2, floor.maxZ - 0.1, root)
    }
    const sideWins = Math.max(2, Math.floor(fd / 4.6))
    for (let i = 0; i < sideWins; i++) {
      const wz = floor.minZ + ((i + 0.5) * fd) / sideWins
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 2.0), glass)
      pane.rotation.y = -Math.PI / 2
      put(pane, floor.maxX - 0.11, 2.2, wz, root)
      put(winFrame(0.12, 0.1, 3.0), floor.maxX - 0.1, 3.25, wz, root)
      put(winFrame(0.12, 0.1, 3.0), floor.maxX - 0.1, 1.15, wz, root)
      put(winFrame(0.12, 2.1, 0.08), floor.maxX - 0.1, 2.2, wz, root)
    }
    // La ciudad que se ve por los ventanales: edificios de distintas alturas con ventanas iluminadas
    const cityTex = (() => {
      const cv = document.createElement('canvas')
      cv.width = 128
      cv.height = 256
      const g = cv.getContext('2d')
      if (g) {
        g.fillStyle = '#b9c7d6'
        g.fillRect(0, 0, 128, 256)
        for (let y = 8; y < 250; y += 14) {
          for (let x = 8; x < 120; x += 14) {
            g.fillStyle = (x * 7 + y * 3) % 5 === 0 ? '#ffe9b0' : '#8fa4ba'
            g.fillRect(x, y, 8, 8)
          }
        }
      }
      const t = new THREE.CanvasTexture(cv)
      t.wrapS = t.wrapT = THREE.RepeatWrapping
      return t
    })()
    let cs = 11
    const crnd = () => { cs = (cs * 16807) % 2147483647; return cs / 2147483647 }
    const tower = (x: number, z: number, w: number, d: number, h: number) => {
      const t = cityTex.clone()
      t.needsUpdate = true
      t.repeat.set(Math.max(1, Math.round(w / 3)), Math.max(1, Math.round(h / 4)))
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial({ map: t, color: 0xdfe8f2 }))
      put(m, x, h / 2 - 0.4, z, root)
    }
    for (let x = floor.minX - 6; x < floor.maxX + 14; ) {
      const w = 3 + crnd() * 4
      tower(x + w / 2, floor.maxZ + 9 + crnd() * 10, w, 4 + crnd() * 4, 10 + crnd() * 22)
      x += w + 0.6 + crnd() * 1.6
    }
    for (let z = floor.minZ - 6; z < floor.maxZ + 6; ) {
      const d = 3 + crnd() * 4
      tower(floor.maxX + 9 + crnd() * 10, z + d / 2, 4 + crnd() * 4, d, 10 + crnd() * 22)
      z += d + 0.6 + crnd() * 1.6
    }

    // Revestimiento de madera en la parte baja de las paredes, moldura superior y cuadros entre las ventanas
    put(box(fw, 1.0, 0.08, 0xe7dccb), fcx, 0.5, floor.maxZ - 0.14, root)
    put(box(fw, 0.06, 0.12, 0xcdb89a), fcx, 1.03, floor.maxZ - 0.14, root)
    put(box(0.08, 1.0, fd, 0xe7dccb), floor.maxX - 0.14, 0.5, fcz, root)
    put(box(0.12, 0.06, fd, 0xcdb89a), floor.maxX - 0.14, 1.03, fcz, root)
    put(box(fw, 0.14, 0.26, 0xfaf7f0), fcx, WALL_H - 0.07, floor.maxZ - 0.05, root)
    const frameAt = (x: number, y: number, z: number, w: number, h: number, rotY: number, color: number) => {
      const fr = new THREE.Group()
      put(box(w, h, 0.06, 0x4a3524), 0, 0, 0, fr)
      put(box(w - 0.14, h - 0.14, 0.07, color), 0, 0, 0.005, fr)
      put(box((w - 0.14) * 0.55, (h - 0.14) * 0.4, 0.075, 0xf3ead8), 0, 0.12, 0.01, fr)
      put(fr, x, y, z, root)
      fr.rotation.y = rotY
    }
    for (let i = 0; i < sideWins - 1; i++) {
      const wz = floor.minZ + ((i + 1) * fd) / sideWins
      frameAt(floor.maxX - 0.2, 2.6, wz, 0.95, 1.3, -Math.PI / 2, i % 2 ? 0x6e8fa8 : 0xc08a4a)
    }

    // Zócalo y plantas grandes en las esquinas
    put(box(fw, 0.18, 0.12, 0xd9d2c3), fcx, 0.09, floor.maxZ - 0.15, root)
    put(box(0.12, 0.18, fd, 0xd9d2c3), floor.maxX - 0.15, 0.09, fcz, root)
    plant(floor.maxX - 0.9, floor.maxZ - 0.9, root, 1.5)

    // Áreas: alfombra suave del color del departamento y mamparas de vidrio en los lados del fondo
    const partition = new THREE.MeshStandardMaterial({ color: 0xe6f3fb, transparent: true, opacity: 0.38, roughness: 0.1, metalness: 0.2, side: THREE.DoubleSide })
    plan.zones.forEach((z) => {
      const c = hex(z.dept.accent)
      const rug = box(z.w - 0.5, 0.03, z.d - 0.5, soft(c, 0.78))
      rug.castShadow = false
      put(rug, z.cx, 0.015, z.cz, root)
      // Mampara trasera y lateral: dividen sin encerrar
      const backLen = z.w * 0.82
      const wallZ = z.cz + z.d / 2 - 0.1
      const WALL = 1.6
      put(new THREE.Mesh(new THREE.BoxGeometry(backLen, WALL, 0.07), new THREE.MeshStandardMaterial({ color: 0xf6f8fa, transparent: true, opacity: 0.8, roughness: 0.4 })), z.cx, WALL / 2, wallZ, root)
      put(box(backLen, 0.07, 0.11, 0xc9a77a), z.cx, WALL + 0.03, wallZ, root)
      // Nombre del área, escrito en la pared
      const cvz = document.createElement('canvas')
      cvz.width = 1200
      cvz.height = 240
      const gz = cvz.getContext('2d')
      if (gz) {
        const label = z.dept.name.toUpperCase()
        let size = 110
        gz.font = `800 ${size}px system-ui, -apple-system, sans-serif`
        while (gz.measureText(label).width > 1120 && size > 40) { size -= 6; gz.font = `800 ${size}px system-ui, -apple-system, sans-serif` }
        gz.textBaseline = 'middle'
        gz.textAlign = 'center'
        gz.fillStyle = `#${deep(c, 0.62).toString(16).padStart(6, '0')}`
        gz.fillText(label, 600, 112)
        gz.fillStyle = `#${deep(c, 0.9).toString(16).padStart(6, '0')}`
        gz.fillRect(420, 190, 360, 10)
      }
      const nameW = backLen * 0.86
      const nameBoard = new THREE.Mesh(new THREE.PlaneGeometry(nameW, nameW / 5), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cvz), transparent: true }))
      nameBoard.rotation.y = Math.PI
      put(nameBoard, z.cx, WALL * 0.52, wallZ - 0.045, root)
      const sideLen = z.d * 0.62
      put(new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.1, sideLen), partition), z.cx + z.w / 2 - 0.1, 0.62, z.cz + (z.d - sideLen) / 2 - 0.1, root)
      put(box(0.09, 0.06, sideLen, 0xc9a77a), z.cx + z.w / 2 - 0.1, 1.18, z.cz + (z.d - sideLen) / 2 - 0.1, root)
      plant(z.cx + z.w / 2 - 0.7, z.cz + z.d / 2 - 0.7, root)
      plant(z.cx - z.w / 2 + 0.7, z.cz + z.d / 2 - 0.7, root, 0.85)
    })

    // Personas en sus escritorios
    const actors: Actor[] = []
    plan.zones.forEach((z) => z.desks.forEach((d) => {
      const o = buildDesk(d.agent, d.x, d.z, z.dept.id, hex(z.dept.accent))
      actors.push(o)
      root.add(o.wrap)
    }))

    // Una "z" sobre quien duerme en el área de descanso
    actors.forEach((o) => {
      const zl = textSprite('z', '#7f8aa3')
      zl.visible = false
      root.add(zl)
      o.zl = zl
    })

    // Oficina de Andrés: plataforma de madera, vidrio y la pantalla central detrás
    const cg = new THREE.Group()
    cg.position.set(plan.ceo.x, 0, plan.ceo.z)
    put(box(CEO_W, PLATFORM_H, CEO_D, 0xcdac78), 0, PLATFORM_H / 2, 0, cg)
    put(box(CEO_W - 0.6, 0.02, CEO_D - 0.6, 0xf1e8d6), 0, PLATFORM_H + 0.01, 0, cg)
    const glassMat = new THREE.MeshStandardMaterial({ color: 0xcfeaff, transparent: true, opacity: 0.2, roughness: 0.05, metalness: 0.3, side: THREE.DoubleSide })
    put(new THREE.Mesh(new THREE.BoxGeometry(CEO_W, 3.0, 0.06), glassMat), 0, PLATFORM_H + 1.5, CEO_D / 2, cg)
    put(new THREE.Mesh(new THREE.BoxGeometry(0.06, 3.0, CEO_D), glassMat), CEO_W / 2, PLATFORM_H + 1.5, 0, cg)
    put(box(CEO_W, 0.08, 0.1, 0x8a6a45), 0, PLATFORM_H + 3.0, CEO_D / 2, cg)
    put(box(0.1, 0.08, CEO_D, 0x8a6a45), CEO_W / 2, PLATFORM_H + 3.0, 0, cg)
    ;[[-CEO_W / 2, CEO_D / 2], [CEO_W / 2, CEO_D / 2], [CEO_W / 2, -CEO_D / 2]].forEach((p) => put(box(0.1, 3.0, 0.1, 0x8a6a45), p[0], PLATFORM_H + 1.5, p[1], cg))
    // Panel con la pantalla (por aprobar, con problemas, trabajando)
    put(box(5.0, 2.6, 0.12, 0xb69362), 0, PLATFORM_H + 2.0, CEO_D / 2 - 0.35, cg)
    const cv = document.createElement('canvas')
    cv.width = 768
    cv.height = 384
    const tex = new THREE.CanvasTexture(cv)
    const screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 2.3), new THREE.MeshBasicMaterial({ map: tex }))
    screenMesh.rotation.y = Math.PI
    put(screenMesh, 0, PLATFORM_H + 2.0, CEO_D / 2 - 0.42, cg)
    // Escritorio grande, silla y a Andrés
    put(box(4.0, 0.1, 1.3, 0x6a4a31), 0, PLATFORM_H + 0.78, 0.2, cg)
    ;[[-1.8, -0.35], [1.8, -0.35], [-1.8, 0.75], [1.8, 0.75]].forEach((p) => put(box(0.08, 0.74, 0.08, 0x3d2b1c), p[0], PLATFORM_H + 0.37, p[1], cg))
    put(box(0.9, 0.55, 0.05, 0x14171d), -0.9, PLATFORM_H + 1.2, -0.1, cg)
    put(box(0.5, 0.025, 0.2, 0xcfd3da), -0.9, PLATFORM_H + 0.85, 0.35, cg)
    put(box(0.34, 0.012, 0.24, 0xf6efe0), 1.0, PLATFORM_H + 0.835, 0.35, cg)
    put(box(0.6, 0.07, 0.6, 0x2a2d36), 0, PLATFORM_H + 0.5, 1.5, cg)
    put(box(0.6, 0.65, 0.07, 0x2a2d36), 0, PLATFORM_H + 0.85, 1.82, cg)
    put(box(0.08, 0.46, 0.08, 0x1c1e25), 0, PLATFORM_H + 0.24, 1.5, cg)
    const ceoSeat = new THREE.Group()
    ceoSeat.position.set(0, PLATFORM_H, 1.5)
    ceoSeat.rotation.y = Math.PI
    cg.add(ceoSeat)
    const ceoPerson = buildPerson({ skin: 0xd9a77f, hair: 0x2a1d14, hairStyle: 'short', beard: 'stubble', shirt: 0xf4f4f6, pants: 0x1f2433, suit: { jacket: 0x273553, tie: 0xb8863b }, scale: 1.02, ghost: false }, 3)
    ceoPerson.group.scale.multiplyScalar(1.15)
    ceoSeat.add(ceoPerson.group)
    put(box(1.6, 0.42, 0.7, 0x51657f), 3.0, PLATFORM_H + 0.21, -1.6, cg) // sofá
    put(box(1.6, 0.4, 0.14, 0x51657f), 3.0, PLATFORM_H + 0.6, -1.95, cg)
    plant(-3.9, -2.3, cg, 1.2)
    plant(-3.9, 2.0, cg, 0.9)
    root.add(cg)

    const plantAt = (x: number, z: number, sc = 1) => plant(x, z, root, sc)
    // ── Sala de descanso: TV con sofás, zona de juegos (billar, ping-pong, futbolito, arcade) y bar de café ──
    const propRects: Rect[] = []
    let coffeePoint: Pt | null = null
    let lounge: { seats: LoungeSeat[] } | null = null
    // Animaciones pequeñas de la sala de descanso (pelota de ping-pong, pantallas, neón, reloj).
    const loungeTickers: ((time: number) => void)[] = []
    // Los partidos de ping-pong duran un rato y luego descansan (30 s jugando de cada 70).
    let gameOn = false
    // Fiesta: de 11 PM a 3 AM quien descansa se va a bailar a la discoteca. partyAmt sube y baja suave (0 a 1).
    let partyOn = false
    let partyAmt = 0
    let liteOn = false // modo ligero: menos efectos para equipos lentos
    let partyCenter: Pt = { x: 0, z: 0 }
    // Puerta de la disco: cerrada (no se puede pasar) mientras no hay fiesta
    let discoDoor: Rect | null = null
    // Confeti: lo llena la disco; se dispara al empezar la fiesta, a medianoche y de vez en cuando
    let confettiBurst: () => void = () => {}
    let nightAmt = 0
    const usable = (sd: LoungeSeat) => (partyOn ? sd.zone === 'disco' : sd.zone !== 'disco')
    {
      const X0 = floor.minX + 1.2 + DISCO_W
      const MZ = floor.maxZ // pared del fondo
      const tvX = X0 + 3.8
      const prop = (cx: number, cz: number, w: number, d: number) => propRects.push({ x0: cx - w / 2, x1: cx + w / 2, z0: cz - d / 2, z1: cz + d / 2 })
      const rugAt = (w: number, d: number, x: number, z: number, c1: string, c2: string) => {
        const t = (() => {
          const cv = document.createElement('canvas')
          cv.width = 256
          cv.height = 256
          const g = cv.getContext('2d')
          if (g) {
            g.fillStyle = c1
            g.fillRect(0, 0, 256, 256)
            g.strokeStyle = c2
            g.lineWidth = 10
            g.strokeRect(14, 14, 228, 228)
            g.lineWidth = 3
            g.strokeRect(34, 34, 188, 188)
          }
          return new THREE.CanvasTexture(cv)
        })()
        const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshStandardMaterial({ map: t, roughness: 0.95 }))
        m.rotation.x = -Math.PI / 2
        m.receiveShadow = true
        put(m, x, 0.02, z, root)
      }
      rugAt(8.6, 6.4, tvX + 0.2, MZ - 4.6, '#cfd8e3', '#7f93ad')
      rugAt(7.8, 7.4, X0 + 12.9, MZ - 5.9, '#d9e4d3', '#6f9a78')

      // — Pared de la TV: panel de madera, pantalla, mueble, bocinas y luz LED —
      put(box(6.6, 3.7, 0.12, 0x8a5a38), tvX, 2.3, MZ - 0.2, root)
      for (let i = 0; i < 9; i++) put(box(0.03, 3.7, 0.14, 0x6f4528), tvX - 3.0 + i * 0.75, 2.3, MZ - 0.2, root)
      const tvTex = (() => {
        const cv = document.createElement('canvas')
        cv.width = 1024
        cv.height = 576
        const g = cv.getContext('2d')
        if (g) {
          const gr = g.createLinearGradient(0, 0, 1024, 576)
          gr.addColorStop(0, '#1a2a6c')
          gr.addColorStop(0.5, '#b21f1f')
          gr.addColorStop(1, '#fdbb2d')
          g.fillStyle = gr
          g.fillRect(0, 0, 1024, 576)
          g.fillStyle = 'rgba(0,0,0,0.35)'
          g.fillRect(0, 456, 1024, 120)
          g.fillStyle = '#fff'
          g.font = '700 62px system-ui, sans-serif'
          g.fillText('Hora del descanso', 48, 526)
          g.beginPath()
          g.arc(512, 250, 72, 0, 7)
          g.fillStyle = 'rgba(255,255,255,0.85)'
          g.fill()
          g.fillStyle = '#b21f1f'
          g.beginPath()
          g.moveTo(488, 210)
          g.lineTo(556, 250)
          g.lineTo(488, 290)
          g.fill()
        }
        return new THREE.CanvasTexture(cv)
      })()
      put(box(4.6, 2.6, 0.1, 0x15171c), tvX, 2.7, MZ - 0.34, root)
      const tvScr = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 2.4), new THREE.MeshBasicMaterial({ map: tvTex }))
      tvScr.rotation.y = Math.PI
      put(tvScr, tvX, 2.7, MZ - 0.41, root)
      put(box(5.6, 0.8, 0.8, 0x6b4a33), tvX, 0.4, MZ - 0.65, root)
      put(box(5.7, 0.06, 0.85, 0x4a3223), tvX, 0.83, MZ - 0.65, root)
      ;[-3.4, 3.4].forEach((dx) => put(box(0.45, 1.4, 0.45, 0x20232a), tvX + dx, 0.7, MZ - 0.7, root))
      put(box(1.1, 0.12, 0.45, 0x2a2e38), tvX - 1.2, 0.92, MZ - 0.65, root)
      put(box(5.2, 0.05, 0.05, 0x35e0ff, { emissive: new THREE.Color(0x35e0ff), emissiveIntensity: 1.2 }), tvX, 1.3, MZ - 0.34, root)
      prop(tvX, MZ - 0.7, 7.4, 0.9)

      // — Muebles —
      const sofa = (x: number, z: number, rotY: number, color: number, seats: number) => {
        const w = seats * 0.85 + 0.35
        const g = new THREE.Group()
        put(box(w, 0.3, 0.95, deep(color, 0.8)), 0, 0.15, 0, g)
        put(box(w - 0.35, 0.23, 0.82, color), 0, 0.415, 0.02, g)
        put(box(w, 0.58, 0.18, deep(color, 0.9)), 0, 0.6, -0.42, g)
        ;[-1, 1].forEach((sd) => put(box(0.18, 0.5, 0.95, deep(color, 0.85)), sd * (w / 2 - 0.09), 0.28, 0, g))
        ;[-1, 1].forEach((sd) => { put(box(0.42, 0.34, 0.12, soft(color, 0.55)), sd * (w / 2 - 0.55), 0.74, -0.3, g).rotation.z = sd * 0.12 })
        g.position.set(x, 0, z)
        g.rotation.y = rotY
        root.add(g)
        contactShadow(w + 0.5, 1.7, x, z, root, 0.2)
        const horizontal = Math.abs(Math.sin(rotY)) < 0.5
        prop(x, z, horizontal ? w : 1.0, horizontal ? 1.0 : w)
      }
      const armchair = (x: number, z: number, rotY: number, color: number) => {
        const g = new THREE.Group()
        put(box(1.05, 0.3, 0.95, deep(color, 0.8)), 0, 0.15, 0, g)
        put(box(0.72, 0.23, 0.82, color), 0, 0.415, 0.02, g)
        put(box(1.05, 0.58, 0.18, deep(color, 0.9)), 0, 0.6, -0.42, g)
        ;[-1, 1].forEach((sd) => put(box(0.16, 0.5, 0.95, deep(color, 0.85)), sd * 0.445, 0.28, 0, g))
        g.position.set(x, 0, z)
        g.rotation.y = rotY
        root.add(g)
        prop(x, z, 1.1, 1.1)
      }
      const beanbag = (x: number, z: number, color: number) => {
        const m = new THREE.Mesh(new THREE.SphereGeometry(0.6, 16, 12), mat(color))
        m.scale.set(1, 0.72, 1)
        m.castShadow = true
        put(m, x, 0.4, z, root)
        prop(x, z, 1.1, 1.1)
      }
      sofa(tvX, MZ - 6.6, 0, 0x5b7a99, 4)
      armchair(X0 + 0.5, MZ - 4.4, Math.PI / 2, 0x4f8a7b)
      armchair(X0 + 7.1, MZ - 4.4, -Math.PI / 2, 0x4f8a7b)
      beanbag(tvX - 1.9, MZ - 2.7, 0xe0b34a)
      beanbag(tvX + 1.9, MZ - 2.5, 0xc2554b)
      beanbag(tvX, MZ - 3.1, 0x4a7fb5)
      put(box(1.8, 0.07, 0.95, 0x7a5a3a), tvX, 0.4, MZ - 4.5, root)
      ;[[-0.8, -0.38], [0.8, -0.38], [-0.8, 0.38], [0.8, 0.38]].forEach((p) => put(box(0.06, 0.38, 0.06, 0x4a3524), tvX + p[0], 0.19, MZ - 4.5 + p[1], root))
      put(box(0.1, 0.1, 0.1, 0xf4f4f4), tvX - 0.4, 0.49, MZ - 4.5, root)
      put(box(0.32, 0.03, 0.24, 0xc2754a), tvX + 0.4, 0.455, MZ - 4.45, root)
      prop(tvX, MZ - 4.5, 2.0, 1.1)
      // Rincón de lectura (frente a la izquierda)
      armchair(X0 + 1.3, MZ - 9.6, Math.PI / 2, 0x6b88a8)
      put(box(0.7, 0.05, 0.5, 0x6b4a33), X0 + 1.3, 0.62, MZ - 8.4, root)
      put(box(0.05, 0.62, 0.05, 0x4a3524), X0 + 1.3, 0.31, MZ - 8.4, root)
      prop(X0 + 1.3, MZ - 8.4, 0.8, 0.6)
      const lampAt = (x: number, z: number) => {
        const g = new THREE.Group()
        put(box(0.05, 1.7, 0.05, 0x2a2e38), 0, 0.85, 0, g)
        put(new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.32, 0.34, 14), new THREE.MeshStandardMaterial({ color: 0xfff1c9, emissive: 0xffe3a0, emissiveIntensity: 0.4 })), 0, 1.85, 0, g)
        put(g, x, 0, z, root)
      }
      lampAt(X0 + 0.2, MZ - 10.6)
      lampAt(tvX + 4.2, MZ - 6.4)

      // — Zona de juegos —
      const poolX = X0 + 11.0
      const poolZ = MZ - 5.2
      const pool = new THREE.Group()
      put(box(3.6, 0.12, 2.0, 0x6b3f23), 0, 0.86, 0, pool)
      put(box(3.2, 0.04, 1.6, 0x2f8a56), 0, 0.92, 0, pool)
      ;[[-1.7, -0.9], [1.7, -0.9], [-1.7, 0.9], [1.7, 0.9], [0, -0.98], [0, 0.98]].forEach((p) => put(new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.06, 12), mat(0x0b0c10)), p[0], 0.95, p[1], pool))
      ;[[-1.6, -0.85], [1.6, -0.85], [-1.6, 0.85], [1.6, 0.85]].forEach((p) => put(box(0.22, 0.84, 0.22, 0x4a2a16), p[0], 0.42, p[1], pool))
      put(box(3.6, 0.16, 0.14, 0x6b3f23), 0, 0.97, -1.0, pool)
      put(box(3.6, 0.16, 0.14, 0x6b3f23), 0, 0.97, 1.0, pool)
      put(box(0.14, 0.16, 2.0, 0x6b3f23), -1.8, 0.97, 0, pool)
      put(box(0.14, 0.16, 2.0, 0x6b3f23), 1.8, 0.97, 0, pool)
      ;[[0.5, 0.1, 0xd83b3b], [0.64, 0, 0xe6c229], [0.64, 0.2, 0x2a63d6], [0.78, -0.1, 0x1b1b1f], [0.78, 0.3, 0xe58a2d], [-0.8, 0.05, 0xffffff]].forEach((bl) => put(new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 8), mat(bl[2] as number)), bl[0] as number, 1.0, bl[1] as number, pool))
      put(pool, poolX, 0, poolZ, root)
      contactShadow(4.4, 2.8, poolX, poolZ, root, 0.22)
      prop(poolX, poolZ, 3.8, 2.2)
      put(box(2.6, 0.08, 0.7, 0x1c2b22, { emissive: new THREE.Color(0xfff0c0), emissiveIntensity: 0.35 }), poolX, 4.4, poolZ, root)
      // ping-pong
      const ppX = X0 + 15.0
      const pp = new THREE.Group()
      put(box(2.7, 0.06, 1.5, 0x2563b8), 0, 0.82, 0, pp)
      put(box(0.03, 0.1, 1.5, 0xffffff), 0, 0.89, 0, pp)
      put(box(2.6, 0.012, 0.02, 0xffffff), 0, 0.855, 0, pp)
      ;[[-1.2, -0.6], [1.2, -0.6], [-1.2, 0.6], [1.2, 0.6]].forEach((p) => put(box(0.07, 0.8, 0.07, 0x20232a), p[0], 0.4, p[1], pp))
      put(box(0.02, 0.18, 1.7, 0xf4f4f4), 0, 0.92, 0, pp)
      pp.rotation.y = Math.PI / 2
      put(pp, ppX, 0, poolZ, root)
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 10), mat(0xffa51f))
      root.add(ball)
      // La pelota solo se mueve cuando hay dos jugando (los dos asientos de pie ocupados y ya en su lugar).
      loungeTickers.push((time) => {
        const players = lounge ? lounge.seats.filter((sd) => sd.play && sd.by) : []
        const pair = players.length === 2 && players.every((sd) => actors.some((a) => a.id === sd.by && a.mv?.stage === 'rest'))
        const on = pair && time % 70 < 30
        gameOn = on
        ball.visible = on
        if (!on) return
        const k = Math.sin(time * 2.6)
        ball.position.set(ppX + Math.sin(time * 1.3) * 0.3, 0.96 + Math.abs(Math.sin(time * 5.2)) * 0.22, poolZ + k * 1.15)
      })
      contactShadow(2.2, 3.4, ppX, poolZ, root, 0.2)
      prop(ppX, poolZ, 1.7, 2.9)
      // futbolito
      const fbX = X0 + 11.0
      const fbZ = MZ - 9.4
      const fb = new THREE.Group()
      fb.rotation.y = Math.PI / 2
      put(box(2.4, 0.28, 1.3, 0x8a4a24), 0, 0.82, 0, fb)
      put(box(2.2, 0.04, 1.1, 0x2f8a56), 0, 0.97, 0, fb)
      for (let i = 0; i < 4; i++) {
        put(box(0.04, 0.04, 1.6, 0xc8ccd4), -0.7 + i * 0.47, 1.04, 0, fb)
        put(box(0.1, 0.14, 0.14, i % 2 ? 0xd83b3b : 0x2a63d6), -0.7 + i * 0.47, 1.0, -0.3 + (i % 3) * 0.3, fb)
      }
      ;[[-1.0, -0.5], [1.0, -0.5], [-1.0, 0.5], [1.0, 0.5]].forEach((p) => put(box(0.1, 0.7, 0.1, 0x4a2a16), p[0], 0.35, p[1], fb))
      put(fb, fbX, 0, fbZ, root)
      contactShadow(2.0, 3.0, fbX, fbZ, root, 0.2)
      prop(fbX, fbZ, 1.6, 2.7)
      // máquinas arcade (de cara al frente)
      const arcade = (x: number, z: number, c1: number, c2: string) => {
        const a = new THREE.Group()
        put(box(0.9, 2.1, 0.8, c1), 0, 1.05, 0, a)
        put(box(0.9, 0.1, 0.9, new THREE.Color(c2).getHex()), 0, 2.1, 0.05, a)
        const sc = (() => {
          const cv = document.createElement('canvas')
          cv.width = 128
          cv.height = 96
          const g = cv.getContext('2d')
          if (g) {
            g.fillStyle = '#08121c'
            g.fillRect(0, 0, 128, 96)
            g.fillStyle = c2
            for (let i = 0; i < 8; i++) g.fillRect(10 + i * 14, 12 + (i % 3) * 10, 9, 9)
            g.fillStyle = '#ff5fa8'
            g.fillRect(56, 70, 18, 8)
          }
          return new THREE.CanvasTexture(cv)
        })()
        const scrMat = new THREE.MeshBasicMaterial({ map: sc })
        const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.52), scrMat)
        put(scr, 0, 1.55, 0.41, a)
        const phase = x * 1.7
        loungeTickers.push((time) => { scrMat.color.setScalar(0.72 + 0.28 * Math.sin(time * 5 + phase)) })
        put(box(0.8, 0.08, 0.5, 0x15171c), 0, 1.1, 0.5, a)
        a.position.set(x, 0, z)
        a.rotation.y = Math.PI
        root.add(a)
        prop(x, z + 0.1, 1.0, 1.1)
      }
      arcade(X0 + 14.0, MZ - 10.8, 0x5a3aa8, '#35e0ff')
      arcade(X0 + 15.1, MZ - 10.8, 0x2a63d6, '#ffcc33')
      arcade(X0 + 16.2, MZ - 10.8, 0xb83b6b, '#35e0ff')

      // — Bar de café, agua, impresora y la pizarra con la agenda —
      const barX = X0 + 11.4
      const bz = MZ - 0.7
      put(box(2.6, 1.05, 0.9, 0xcdac78), barX, 0.525, bz, root)
      put(box(2.7, 0.07, 1.0, 0xf3ead8), barX, 1.08, bz, root)
      put(box(0.55, 0.55, 0.42, 0x2a2e38), barX - 0.7, 1.4, bz, root)
      put(box(0.5, 0.05, 0.4, 0xc23b3b), barX - 0.7, 1.7, bz, root)
      ;[0.1, 0.35, 0.6].forEach((dx) => put(new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.05, 0.1, 10), mat(0xf6f6f6)), barX + dx, 1.17, bz - 0.1, root))
      prop(barX, bz, 2.7, 1.0)
      const cool = new THREE.Group()
      put(box(0.5, 0.9, 0.5, 0xf1f3f6), 0, 0.45, 0, cool)
      put(new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.55, 14), new THREE.MeshStandardMaterial({ color: 0xbfe3ff, transparent: true, opacity: 0.75 })), 0, 1.18, 0, cool)
      put(cool, X0 + 9.2, 0, bz, root)
      prop(X0 + 9.2, bz, 0.6, 0.6)
      put(box(0.9, 1.9, 0.8, 0xd9dde3), X0 + 13.2, 0.95, bz, root)
      put(box(0.04, 1.1, 0.04, 0x9aa1ad), X0 + 12.8, 1.2, bz - 0.42, root)
      prop(X0 + 13.2, bz, 1.0, 0.9)
      const printer = new THREE.Group()
      put(box(1.0, 0.8, 0.7, 0xe9e4da), 0, 0.4, 0, printer)
      put(box(0.8, 0.28, 0.5, 0xf4f4f6), 0, 0.94, 0, printer)
      put(box(0.5, 0.02, 0.3, 0xffffff), 0, 1.1, 0.1, printer)
      put(printer, X0 + 14.7, 0, bz, root)
      prop(X0 + 14.7, bz, 1.1, 0.8)
      ;[0, 1].forEach((i) => {
        put(new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.06, 14), mat(0x2a2e38)), barX + 0.2 + i * 1.1, 0.82, bz - 1.4, root)
        put(box(0.06, 0.8, 0.06, 0x9aa1ad), barX + 0.2 + i * 1.1, 0.4, bz - 1.4, root)
        prop(barX + 0.2 + i * 1.1, bz - 1.4, 0.5, 0.5)
      })
      coffeePoint = { x: barX - 1.0, z: bz - 1.6 }
      // Pizarra: horarios reales de los agentes (cuelga de la pared, sobre la impresora y el refrigerador)
      const board = document.createElement('canvas')
      board.width = 960
      board.height = 560
      const bg = board.getContext('2d')
      if (bg) {
        bg.fillStyle = '#ffffff'
        bg.fillRect(0, 0, 960, 560)
        bg.fillStyle = '#2f3b5c'
        bg.font = '800 54px system-ui, sans-serif'
        bg.fillText('Agenda del equipo', 40, 80)
        bg.fillStyle = '#b8863b'
        bg.fillRect(40, 100, 300, 8)
        bg.font = '600 38px system-ui, sans-serif'
        const rows: [string, string][] = [['Mar y vie 7:00', 'Temas nuevos'], ['Lun y jue 10:00', 'Noticias del IRS'], ['Sáb 8:00', 'Métricas de la semana'], ['Sáb 9:00', 'Posts de la semana'], ['L–V tarde', 'Publicación'], ['11 PM–7 AM', 'Todos descansan']]
        rows.forEach(([x, y], i) => {
          bg.fillStyle = '#3b6cff'
          bg.fillText(x, 40, 185 + i * 62)
          bg.fillStyle = '#2a2e38'
          bg.fillText(y, 340, 185 + i * 62)
        })
      }
      const wb = new THREE.Group()
      put(box(3.2, 1.9, 0.08, 0xf2f2f2), 0, 0, 0, wb)
      const wbFace = new THREE.Mesh(new THREE.PlaneGeometry(3.0, 1.77), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(board) }))
      wbFace.rotation.y = Math.PI
      put(wbFace, 0, 0, -0.045, wb)
      put(wb, X0 + 16.0, 3.0, MZ - 0.25, root)
      plantAt(X0 + 8.2, MZ - 1.0, 1.3)

      // Reloj de pared con la hora real de Colombia
      const clockCv = document.createElement('canvas')
      clockCv.width = 256
      clockCv.height = 256
      const clockTex = new THREE.CanvasTexture(clockCv)
      let clockMin = -1
      const drawClock = () => {
        const g = clockCv.getContext('2d')
        if (!g) return
        const col = new Date(Date.now() - 5 * 3600 * 1000)
        const h = col.getUTCHours() % 12
        const m = col.getUTCMinutes()
        if (m === clockMin) return
        clockMin = m
        g.clearRect(0, 0, 256, 256)
        g.fillStyle = '#fbfbf8'
        g.beginPath(); g.arc(128, 128, 120, 0, Math.PI * 2); g.fill()
        g.strokeStyle = '#2f3b5c'; g.lineWidth = 10; g.stroke()
        g.fillStyle = '#2f3b5c'
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2
          g.fillRect(128 + Math.sin(a) * 100 - 4, 128 - Math.cos(a) * 100 - 4, 8, 8)
        }
        const hand = (ang: number, len: number, w: number, c: string) => {
          g.strokeStyle = c; g.lineWidth = w; g.lineCap = 'round'
          g.beginPath(); g.moveTo(128, 128); g.lineTo(128 + Math.sin(ang) * len, 128 - Math.cos(ang) * len); g.stroke()
        }
        hand(((h + m / 60) / 12) * Math.PI * 2, 56, 10, '#2a2e38')
        hand((m / 60) * Math.PI * 2, 86, 6, '#3b6cff')
        clockTex.needsUpdate = true
      }
      drawClock()
      const clock = new THREE.Mesh(new THREE.CircleGeometry(0.5, 32), new THREE.MeshBasicMaterial({ map: clockTex, transparent: true }))
      clock.rotation.y = Math.PI
      put(clock, X0 + 11.4, 3.2, MZ - 0.3, root)
      loungeTickers.push(() => drawClock())

      // — Sombras, plantas y el letrero del área —
      plantAt(X0 + 0.2, MZ - 1.0, 1.5)
      plantAt(X0 + 16.6, MZ - 1.2, 1.4)
      plantAt(X0 + 7.4, MZ - 11.0, 1.2)
      const lcv = document.createElement('canvas')
      lcv.width = 960
      lcv.height = 200
      const lg = lcv.getContext('2d')
      if (lg) {
        lg.fillStyle = '#f6efe0'
        lg.fillRect(0, 0, 960, 200)
        lg.fillStyle = '#7a5a3a'
        lg.font = '800 96px system-ui, sans-serif'
        lg.textAlign = 'center'
        lg.textBaseline = 'middle'
        lg.fillText('SALA DE DESCANSO', 480, 108)
      }
      const lsign = new THREE.Group()
      put(new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.7, 0.06), new THREE.MeshStandardMaterial({ color: 0xf6efe0 })), 0, 0, 0, lsign)
      const lface = new THREE.Mesh(new THREE.PlaneGeometry(3.7, 0.7 * 0.97), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(lcv) }))
      lface.rotation.y = Math.PI
      put(lface, 0, 0, -0.035, lsign)
      ;[-1.7, 1.7].forEach((dx) => put(box(0.06, 1.7, 0.06, 0x7a5a3a), dx, -0.85, 0, lsign))
      put(lsign, X0 + 6.0, 2.3, MZ - 11.9, root)

      // — Asientos (cada uno con el punto libre desde donde se acomoda la persona) —
      const seatList: LoungeSeat[] = []
      for (let i = 0; i < 4; i++) {
        const dx = (i - 1.5) * 0.85
        seatList.push({ x: tvX + dx, z: MZ - 6.7, face: 0, approach: { x: tvX + dx, z: MZ - 5.55 } })
      }
      seatList.push({ x: X0 + 0.5, z: MZ - 4.4, face: Math.PI / 2, approach: { x: X0 + 1.6, z: MZ - 4.4 } })
      seatList.push({ x: X0 + 7.1, z: MZ - 4.4, face: -Math.PI / 2, approach: { x: X0 + 6.0, z: MZ - 4.4 } })
      seatList.push({ x: tvX - 1.9, z: MZ - 2.7, face: 0, y: -0.1, approach: { x: tvX - 1.9, z: MZ - 3.6 } })
      seatList.push({ x: tvX + 1.9, z: MZ - 2.5, face: 0, y: -0.1, approach: { x: tvX + 1.9, z: MZ - 3.4 } })
      seatList.push({ x: tvX, z: MZ - 3.1, face: 0, y: -0.1, approach: { x: tvX, z: MZ - 3.9 } })
      seatList.push({ x: X0 + 1.3, z: MZ - 9.6, face: Math.PI / 2, approach: { x: X0 + 2.4, z: MZ - 9.6 } })
      // Dos lugares de pie, uno frente al otro, para jugar ping-pong
      seatList.push({ x: ppX, z: poolZ - 1.9, face: 0, play: true, approach: { x: ppX, z: poolZ - 2.9 } })
      seatList.push({ x: ppX, z: poolZ + 1.9, face: Math.PI, play: true, approach: { x: ppX, z: poolZ + 2.9 } })

      // — Discoteca secreta: de día es un cuarto cerrado (una "bodega"); con la fiesta se abre y se ve por dentro —
      {
        const DX0 = floor.minX + 1.0
        const DW = DISCO_W - 1.6
        const dcx = DX0 + DW / 2
        const RZ0 = MZ - (DISCO_D - 0.4)
        const RZ1 = MZ - 0.4
        const RZC = (RZ0 + RZ1) / 2
        const RLEN = RZ1 - RZ0
        const RX1 = DX0 + DW
        const WH = 3.8
        const doorX0 = dcx - 0.9
        const doorX1 = dcx + 0.9
        const frameMat = 0x120d24
        const D = new THREE.Group() // todo lo de adentro: solo se ve durante la fiesta
        root.add(D)
        const d = <T extends THREE.Object3D>(o: T, x: number, y: number, z: number) => put(o, x, y, z, D)
        const glow = (c: number, i = 0.8) => ({ emissive: new THREE.Color(c), emissiveIntensity: i })

        // Piso oscuro y pared del fondo
        const darkFloor = new THREE.Mesh(new THREE.PlaneGeometry(DW, RLEN), new THREE.MeshStandardMaterial({ color: 0x17112b, roughness: 0.5 }))
        darkFloor.rotation.x = -Math.PI / 2
        d(darkFloor, dcx, 0.02, RZC)
        d(box(DW, 5.4, 0.14, 0x120d24), dcx, 2.7, MZ - 0.3)

        // Pista: ocho por cuatro baldosas que cambian de color al ritmo
        // Zona de baile: entre los reservados (izquierda), el bar (derecha), la puerta (frente) y el escenario (fondo)
        const TC = Math.max(6, Math.floor((DW - 9.5) / 1.35))
        const TR = Math.max(4, Math.floor((RLEN - 6.6) / 1.35))
        const px = DX0 + 4.3 + (TC * 1.35) / 2
        const pz = RZ0 + 2.4 + (TR * 1.35) / 2
        const tiles: { m: THREE.MeshStandardMaterial; c: number; r: number }[] = []
        for (let r = 0; r < TR; r++) {
          for (let c = 0; c < TC; c++) {
            const m = new THREE.MeshStandardMaterial({ color: 0x1b1530, emissive: 0x000000, roughness: 0.2, metalness: 0.5, envMap: envTex, envMapIntensity: 0.9 })
            d(new THREE.Mesh(new THREE.BoxGeometry(1.29, 0.05, 1.29), m), px + (c - (TC - 1) / 2) * 1.35, 0.05, pz + (r - (TR - 1) / 2) * 1.35)
            tiles.push({ m, c, r })
          }
        }

        // Escenario del DJ con pantalla LED (barras de ecualizador) y letrero de neón
        d(box(9.4, 0.2, 2.6, 0x1c1530), dcx, 0.1, MZ - 1.9)
        d(box(9.4, 0.05, 0.05, 0xff3df0, glow(0xff3df0, 0.9)), dcx, 0.22, MZ - 3.22)
        const ledCv = document.createElement('canvas')
        ledCv.width = 768
        ledCv.height = 192
        const lg = ledCv.getContext('2d')
        const ledTex = new THREE.CanvasTexture(ledCv)
        let ledAt = -1
        const drawLed = (time: number, a: number) => {
          if (!lg) return
          lg.fillStyle = '#0b0718'
          lg.fillRect(0, 0, 768, 192)
          for (let i = 0; i < 36; i++) {
            const h = a * (24 + (0.5 + 0.5 * Math.sin(time * 6 + i * 0.9)) * (0.4 + 0.6 * (0.5 + 0.5 * Math.sin(time * 2.3 + i * 1.7))) * 140)
            lg.fillStyle = `hsl(${(time * 60 + i * 14) % 360},95%,58%)`
            lg.fillRect(i * 21 + 3, 186 - h, 16, h)
          }
          ledTex.needsUpdate = true
        }
        drawLed(0, 0)
        const led = new THREE.Mesh(new THREE.PlaneGeometry(9.2, 2.3), new THREE.MeshBasicMaterial({ map: ledTex }))
        led.rotation.y = Math.PI
        d(led, dcx, 2.5, MZ - 0.42)
        const nv = document.createElement('canvas')
        nv.width = 1024
        nv.height = 256
        const ng = nv.getContext('2d')
        if (ng) {
          ng.clearRect(0, 0, 1024, 256)
          ng.textAlign = 'center'
          ng.textBaseline = 'middle'
          ng.font = '900 230px system-ui, sans-serif'
          ng.shadowColor = '#ff3df0'
          ng.shadowBlur = 34
          ng.fillStyle = '#ffd6fb'
          ng.fillText('DISCO', 512, 128)
        }
        const neonMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(nv), transparent: true, color: 0x555555 })
        const neon = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 1.15), neonMat)
        neon.rotation.y = Math.PI
        d(neon, dcx, 4.4, MZ - 0.42)
        const doorSign = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 0.42), neonMat)
        doorSign.rotation.y = Math.PI
        d(doorSign, dcx, 3.4, RZ0 - 0.14)
        const glass = (c: number, a = 0.8) => mat(c, { transparent: true, opacity: a, roughness: 0.1, metalness: 0.1 })
        const metalM = (c = 0xc9ced8) => mat(c, { metalness: 0.8, roughness: 0.25, envMap: envTex, envMapIntensity: 0.8 })
        // Cabina del DJ: mesa con frente luminoso, dos tornamesas con disco y brazo, mezcladora con perillas, laptop y audífonos
        const bz = MZ - 2.5
        const BT = 1.2
        d(box(3.0, 1.0, 0.9, 0x1b1530), dcx, 0.7, bz)
        d(box(3.14, 0.06, 1.0, 0x2a2142), dcx, BT + 0.03, bz)
        d(box(2.8, 0.66, 0.03, 0x0b0718), dcx, 0.68, bz - 0.46)
        const djFace = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 0.55), new THREE.MeshBasicMaterial({
          map: (() => {
            const cv = document.createElement('canvas')
            cv.width = 512
            cv.height = 112
            const g = cv.getContext('2d')
            if (g) {
              g.fillStyle = '#0b0718'
              g.fillRect(0, 0, 512, 112)
              g.font = '900 78px system-ui, sans-serif'
              g.textAlign = 'center'
              g.textBaseline = 'middle'
              g.shadowColor = '#ff3df0'
              g.shadowBlur = 18
              g.fillStyle = '#ffd6fb'
              g.fillText('DJ  CRON', 256, 58)
            }
            return new THREE.CanvasTexture(cv)
          })(),
        }))
        djFace.rotation.y = Math.PI
        d(djFace, dcx, 0.68, bz - 0.48)
        d(box(2.9, 0.05, 0.04, 0xff3df0, glow(0xff3df0)), dcx, 0.28, bz - 0.47)
        // Discos de vinilo con surcos (giran)
        const recCv = document.createElement('canvas')
        recCv.width = 256
        recCv.height = 256
        const rg = recCv.getContext('2d')
        if (rg) {
          rg.fillStyle = '#0c0c10'
          rg.fillRect(0, 0, 256, 256)
          for (let r = 40; r < 124; r += 4) { rg.strokeStyle = r % 8 === 0 ? '#2a2a33' : '#17171d'; rg.lineWidth = 1.5; rg.beginPath(); rg.arc(128, 128, r, 0, Math.PI * 2); rg.stroke() }
          rg.fillStyle = '#ff3df0'
          rg.beginPath(); rg.arc(128, 128, 34, 0, Math.PI * 2); rg.fill()
          rg.fillStyle = '#0c0c10'
          rg.beginPath(); rg.arc(128, 128, 5, 0, Math.PI * 2); rg.fill()
          rg.fillStyle = '#ffffff'
          rg.fillRect(100, 124, 56, 4)
        }
        const recTex = new THREE.CanvasTexture(recCv)
        const records: THREE.Mesh[] = []
        ;[-0.95, 0.95].forEach((dx) => {
          d(box(0.84, 0.07, 0.66, 0x15151b), dcx + dx, BT + 0.095, bz)
          d(new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.02, 24), metalM(0xc7ccd6)), dcx + dx - 0.05, BT + 0.14, bz)
          const rec = new THREE.Mesh(new THREE.CylinderGeometry(0.255, 0.255, 0.012, 32), [mat(0x0c0c10), new THREE.MeshStandardMaterial({ map: recTex, roughness: 0.35 }), mat(0x0c0c10)])
          d(rec, dcx + dx - 0.05, BT + 0.156, bz)
          records.push(rec)
          // Brazo del tornamesa y control de velocidad
          d(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.035, 0.07, 10), metalM()), dcx + dx + 0.33, BT + 0.17, bz - 0.22)
          const arm = d(box(0.012, 0.012, 0.36, 0xdfe3ea, { metalness: 0.7 }), dcx + dx + 0.24, BT + 0.19, bz - 0.06)
          arm.rotation.y = 0.35
          d(box(0.04, 0.02, 0.05, 0x20242c), dcx + dx + 0.17, BT + 0.19, bz + 0.12)
          d(box(0.025, 0.012, 0.2, 0x3a3f4a), dcx + dx + 0.38, BT + 0.135, bz + 0.18)
          d(box(0.03, 0.02, 0.04, 0xff3df0, glow(0xff3df0, 0.6)), dcx + dx + 0.38, BT + 0.15, bz + 0.15)
        })
        // Mezcladora: perillas de colores, faders y luces de nivel
        d(box(0.58, 0.08, 0.52, 0x20202a), dcx, BT + 0.1, bz)
        const knobCols = [0xff3df0, 0x3dd9ff, 0xffe14d, 0x7cff6b]
        for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) d(new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.03, 8), mat(knobCols[c], { emissive: new THREE.Color(knobCols[c]), emissiveIntensity: 0.25 })), dcx - 0.21 + c * 0.14, BT + 0.165, bz - 0.15 + r * 0.1)
        for (let c = 0; c < 4; c++) { d(box(0.012, 0.01, 0.12, 0x0b0b10), dcx - 0.21 + c * 0.14, BT + 0.145, bz + 0.2); d(box(0.04, 0.02, 0.025, 0xe6e9ef), dcx - 0.21 + c * 0.14, BT + 0.16, bz + 0.2 - ((c * 5) % 3) * 0.03) }
        const leds: THREE.MeshStandardMaterial[] = []
        for (let i = 0; i < 8; i++) {
          const m = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: new THREE.Color(i < 5 ? 0x7cff6b : i < 7 ? 0xffe14d : 0xff3d3d), emissiveIntensity: 0 })
          d(new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.012, 0.012), m), dcx - 0.24 + i * 0.07, BT + 0.15, bz - 0.23)
          leds.push(m)
        }
        // Laptop y audífonos
        d(box(0.46, 0.02, 0.32, 0xc3c8d0), dcx + 1.2, BT + 0.07, bz + 0.2)
        const lid = d(box(0.46, 0.3, 0.012, 0xaab0ba), dcx + 1.2, BT + 0.22, bz + 0.37)
        lid.rotation.x = -0.35
        d(box(0.42, 0.26, 0.01, 0x123a5a, glow(0x2b78c2, 0.5)), dcx + 1.2, BT + 0.22, bz + 0.36).rotation.x = -0.35
        const hp = d(new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.014, 6, 16, Math.PI), mat(0x20242c)), dcx - 1.2, BT + 0.14, bz + 0.25)
        hp.rotation.z = 0
        ;[-0.09, 0.09].forEach((hx) => d(new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.035, 10), mat(0xff3df0)), dcx - 1.2 + hx, BT + 0.1, bz + 0.25))
        propRects.push({ x0: dcx - 1.6, x1: dcx + 1.6, z0: bz - 0.5, z1: bz + 0.5 })
        // Estructura de luces sobre el escenario: viga metálica con cabezas móviles que barren la pista
        const trussY = 3.7
        const trussC = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 9.0, 8), metalM(0x6b7280))
        trussC.rotation.z = Math.PI / 2
        d(trussC, dcx, trussY, MZ - 3.6)
        ;[-4.5, 4.5].forEach((tx) => d(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, trussY, 8), metalM(0x6b7280)), dcx + tx, trussY / 2, MZ - 3.6))
        const movers: { g: THREE.Group; beam: THREE.MeshBasicMaterial; head: THREE.Mesh; i: number }[] = [0xff3df0, 0x3dd9ff, 0xffe14d, 0x7cff6b, 0xff7a3d, 0xb58cff].map((col, i) => {
          const mg = new THREE.Group()
          mg.position.set(dcx - 3.75 + i * 1.5, trussY - 0.12, MZ - 3.6)
          D.add(mg)
          put(box(0.22, 0.12, 0.22, 0x15171c), 0, 0, 0, mg)
          const hg = new THREE.Group()
          mg.add(hg)
          const head = put(new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.09, 0.26, 10), mat(0x20242c)), 0, -0.18, 0, hg) as THREE.Mesh
          put(new THREE.Mesh(new THREE.CircleGeometry(0.1, 12), new THREE.MeshBasicMaterial({ color: col })), 0, -0.32, 0, hg).rotation.x = Math.PI / 2
          const bm = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })
          put(new THREE.Mesh(new THREE.ConeGeometry(0.75, 3.4, 16, 1, true), bm), 0, -2.05, 0, hg)
          return { g: hg, beam: bm, head, i }
        })
        const woofers: THREE.Mesh[] = []
        ;[dcx - 5.4, dcx + 5.4].forEach((sx) => {
          d(box(0.95, 2.1, 0.8, 0x15121f), sx, 1.05, MZ - 1.4)
          ;[0.55, 1.5].forEach((y) => {
            const w = new THREE.Mesh(new THREE.CylinderGeometry(y > 1 ? 0.2 : 0.3, y > 1 ? 0.2 : 0.3, 0.06, 16), mat(0x2f2a44))
            w.rotation.x = Math.PI / 2
            d(w, sx, y, MZ - 1.82)
            woofers.push(w)
          })
          propRects.push({ x0: sx - 0.48, x1: sx + 0.48, z0: MZ - 1.8, z1: MZ - 1.0 })
        })

        // Bola disco con haces de luz sobre la pista
        const bcz = pz
        d(new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.4, 6), mat(0x9aa1ad)), px, 5.3, bcz)
        const ballMat = new THREE.MeshStandardMaterial({ color: 0xe8ecff, metalness: 1, roughness: 0.12, flatShading: true, emissive: 0x8f8fff, emissiveIntensity: 0, envMap: envTex, envMapIntensity: 1.6 })
        const ball = d(new THREE.Mesh(new THREE.SphereGeometry(0.55, 12, 8), ballMat), px, 4.6, bcz)
        const beams: { g: THREE.Group; mat: THREE.MeshBasicMaterial }[] = [0xff3df0, 0x3dd9ff, 0xffe14d, 0x7cff6b].map((color) => {
          const bm = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })
          const g = new THREE.Group()
          put(new THREE.Mesh(new THREE.ConeGeometry(1.1, 4.2, 18, 1, true), bm), 0, -2.1, 0, g)
          d(g, px, 4.6, bcz)
          return { g, mat: bm }
        })
        const lightC = new THREE.PointLight(0xffb86b, 0, 11, 2) // luz cálida sobre el bar (para que no se vea oscuro)
        const spotA = new THREE.SpotLight(0xffe9ff, 0, 18, 0.5, 0.55, 1.6)
        const spotB = new THREE.SpotLight(0xd6f6ff, 0, 18, 0.5, 0.55, 1.6)
        d(spotA, px - 3, 4.2, MZ - 3.8)
        d(spotB, px + 3, 4.2, MZ - 3.8)
        D.add(spotA.target)
        D.add(spotB.target)
        const lightA = new THREE.PointLight(0xff3df0, 0, 14, 2)
        const lightB = new THREE.PointLight(0x3dd9ff, 0, 14, 2)
        put(lightA, px - 4.5, 3.4, pz + 1.5, root)
        put(lightB, px + 4.5, 3.4, pz - 1.5, root)

        // Bar largo pegado a la pared derecha: barra de madera, repisas iluminadas con botellas, copas con adornos, grifos y taburetes
        const barX = RX1 - 1.9 // detrás de la barra queda un pasillo para los bartenders
        put(lightC, barX - 2.0, 2.7, MZ - 8.7, root)
        const barZ0 = RZ0 + 2.4
        const barZ1 = MZ - 3.3
        const barL = barZ1 - barZ0
        const barC = (barZ0 + barZ1) / 2
        // Barra: cuerpo oscuro con listones, tapa de madera brillante, riel para los pies y tira de luz
        d(box(0.8, 1.06, barL, 0x2b1c14), barX, 0.53, barC)
        for (let zz = barZ0 + 0.2; zz < barZ1; zz += 0.34) d(box(0.03, 0.9, 0.06, 0x4a3022), barX - 0.41, 0.5, zz)
        d(box(1.05, 0.07, barL + 0.3, 0x7a4a2a, { roughness: 0.25 }), barX, 1.1, barC)
        d(box(0.05, 0.05, barL - 0.2, 0xb58cff, glow(0xb58cff, 0.9)), barX - 0.43, 1.05, barC)
        const rail = d(new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, barL - 0.4, 8), metalM()), barX - 0.62, 0.25, barC)
        rail.rotation.x = Math.PI / 2
        // Repisas del fondo con luz cálida detrás de las botellas
        d(box(0.05, 1.25, barL - 0.2, 0xffb35a, glow(0xffa24a, 0.55)), RX1 - 0.08, 1.95, barC)
        ;[1.62, 2.1].forEach((y) => d(box(0.42, 0.04, barL - 0.3, 0x5a3a24), RX1 - 0.3, y, barC))
        const bottleKinds = ['wine', 'whisky', 'round', 'wine', 'round', 'whisky']
        const bottleCols = [0x2e7d32, 0xc77b2a, 0xe8f4f8, 0x6a1b3a, 0x4dd0e1, 0xb06a1e, 0xf2b84b, 0x4f8cff]
        const addBottle = (kind: string, col: number, x: number, y: number, zq: number) => {
          const g = new THREE.Group()
          const gl = glass(col, 0.88)
          if (kind === 'whisky') {
            g.add(at(new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.2, 0.065), gl), 0, 0.1, 0))
            g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.026, 0.07, 8), gl), 0, 0.235, 0))
            g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.03, 8), mat(0x2a2e38)), 0, 0.285, 0))
          } else if (kind === 'round') {
            g.add(at(new THREE.Mesh(new THREE.SphereGeometry(0.075, 12, 10), gl), 0, 0.075, 0))
            g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.13, 8), gl), 0, 0.2, 0))
            g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.03, 8), metalM(0xd4af37)), 0, 0.275, 0))
          } else {
            g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.044, 0.2, 10), gl), 0, 0.1, 0))
            g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.044, 0.09, 10), gl), 0, 0.245, 0))
            g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.019, 0.1, 8), gl), 0, 0.34, 0))
            g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.03, 8), metalM(0xd4af37)), 0, 0.405, 0))
          }
          g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.0455, 0.0455, 0.075, 10), mat(0xf4efe4)), 0, 0.1, 0))
          g.position.set(x, y, zq)
          D.add(g)
        }
        const nBot = Math.floor((barL - 0.9) / 0.3)
        for (let i = 0; i < nBot; i++) {
          const zq = barZ0 + 0.45 + i * 0.3
          addBottle(bottleKinds[i % 6], bottleCols[i % 8], RX1 - 0.3, 1.64, zq)
          addBottle(bottleKinds[(i + 3) % 6], bottleCols[(i + 3) % 8], RX1 - 0.3, 2.12, zq)
        }
        // Copas de martini, vasos largos con hielo y pajilla, coctelera, hielera, grifos y caja registradora sobre la barra
        const martini = (x: number, zq: number, col: number) => {
          const g = new THREE.Group()
          const cone = new THREE.Mesh(new THREE.ConeGeometry(0.065, 0.075, 12, 1, true), glass(0xe8f4f8, 0.5))
          cone.rotation.x = Math.PI
          g.add(at(cone, 0, 0.135, 0))
          g.add(at(new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.05, 12), mat(col, { transparent: true, opacity: 0.95 })).rotateX(Math.PI), 0, 0.148, 0))
          g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.1, 6), glass(0xe8f4f8, 0.7)), 0, 0.07, 0))
          g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.006, 10), glass(0xe8f4f8, 0.7)), 0, 0.02, 0))
          g.add(at(new THREE.Mesh(new THREE.SphereGeometry(0.014, 6, 6), mat(0x4f9e5f)), 0.03, 0.18, 0)) // aceituna / limón
          g.position.set(x, 1.135, zq)
          D.add(g)
        }
        const highball = (x: number, zq: number, col: number) => {
          const g = new THREE.Group()
          g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.036, 0.16, 12), glass(0xe8f4f8, 0.4)), 0, 0.08, 0))
          g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.039, 0.034, 0.12, 12), mat(col, { transparent: true, opacity: 0.9 })), 0, 0.07, 0))
          ;[[-0.012, 0.13, 0.01], [0.015, 0.125, -0.012], [0.0, 0.14, -0.018]].forEach(([ix, iy, iz]) => g.add(at(new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.022, 0.022), glass(0xffffff, 0.75)), ix, iy, iz)))
          const straw = at(new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.2, 0.008), mat(0xe5484d)), 0.014, 0.12, 0)
          straw.rotation.z = -0.15
          g.add(straw)
          g.position.set(x, 1.135, zq)
          D.add(g)
        }
        const cocktailCols = [0xff6b6b, 0x4dd0e1, 0xffd54f, 0x9ccc65, 0xba68c8, 0xff9f43]
        for (let zq = barZ0 + 0.7, i = 0; zq < barZ1 - 0.5; zq += 1.15, i++) {
          if (i % 3 === 0) martini(barX + 0.12, zq, cocktailCols[i % 6])
          else if (i % 3 === 1) highball(barX + 0.12, zq, cocktailCols[(i + 2) % 6])
          else {
            const bowl = d(new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 6, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), mat(0xf4efe4)), barX + 0.12, 1.19, zq)
            bowl.rotation.x = Math.PI
            ;[0xf2b84b, 0xd9822b, 0xf2b84b].forEach((c, k) => d(new THREE.Mesh(new THREE.SphereGeometry(0.03, 6, 6), mat(c)), barX + 0.12 + (k - 1) * 0.04, 1.2, zq + (k % 2) * 0.03)) // snacks
          }
        }
        ;[barC - 0.8, barC, barC + 0.8].forEach((zq, i) => { // grifos de cerveza
          d(new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 0.28, 8), metalM()), barX + 0.28, 1.28, zq)
          d(new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.14, 8), mat([0xe5484d, 0x2f6fe4, 0x4f9e5f][i])), barX + 0.28, 1.46, zq)
        })
        d(box(0.5, 0.22, 0.4, 0x2a2e38), barX + 0.3, 1.25, barC + 2.4) // caja registradora
        d(box(0.3, 0.16, 0.02, 0x4a8cff, glow(0x4a8cff, 0.5)), barX + 0.3, 1.45, barC + 2.4)
        d(new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.09, 0.3, 12), metalM()), barX + 0.2, 1.28, barC - 2.2) // hielera
        d(new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.2, 10), metalM(0xe6e9ef)), barX + 0.1, 1.24, barC + 1.5) // coctelera
        // Letrero de neón BAR
        const barNeonCv = document.createElement('canvas')
        barNeonCv.width = 512
        barNeonCv.height = 200
        const bnx = barNeonCv.getContext('2d')
        if (bnx) {
          bnx.textAlign = 'center'
          bnx.textBaseline = 'middle'
          bnx.font = '900 160px system-ui, sans-serif'
          bnx.shadowColor = '#3dd9ff'
          bnx.shadowBlur = 30
          bnx.fillStyle = '#d6f6ff'
          bnx.fillText('BAR', 256, 100)
        }
        const barNeonMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(barNeonCv), transparent: true, color: 0x555555 })
        const barNeon = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 0.78), barNeonMat)
        barNeon.rotation.y = -Math.PI / 2
        d(barNeon, RX1 - 0.12, 3.15, barC)
        // Taburetes: la mitad de los clientes se sienta
        const stoolM = mat(0x6a2d8f, { roughness: 0.5 })
        for (let k = 0; k < Math.floor((barL - 0.6) / 1.15); k += 2) {
          const sz = barZ0 + 0.6 + k * 1.15
          const sxp = barX - 1.1
          d(new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.07, 16), stoolM), sxp, 0.67, sz)
          d(new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.64, 8), metalM()), sxp, 0.33, sz)
          d(new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.03, 16), metalM()), sxp, 0.015, sz)
          const ring = d(new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.012, 6, 16), metalM()), sxp, 0.33, sz)
          ring.rotation.x = Math.PI / 2
        }
        propRects.push({ x0: barX - 0.55, x1: RX1, z0: barZ0 - 0.1, z1: barZ1 + 0.1 })
        // Dos bartenders detrás de la barra, mirando hacia la pista, sirviendo tragos
        const bartenders = [
          { id: 'bartender-a', name: 'Camila', z: barC - barL * 0.26, hair: 'ponytail' as const },
          { id: 'bartender-b', name: 'Mateo', z: barC + barL * 0.26, hair: 'short' as const },
        ].map((b, i) => {
          const base = specFor(b.id, 0x17171c, false, b.name)
          const person = buildPerson({ ...base, hairStyle: b.hair, outfit: i === 0 ? 'blouse' : 'shirt', shirt: 0xf6f6f6, pants: 0x17171c, apron: true, beard: i === 0 ? 'none' : 'full', badge: 0xff3df0 }, 5 + i * 3)
          person.group.scale.multiplyScalar(1.1)
          person.group.position.set(RX1 - 1.05, 0, b.z)
          person.group.rotation.y = -Math.PI / 2
          D.add(person.group)
          return person
        })

        // Reservados (sofás con mesita) pegados a la pared izquierda
        const boothZ: number[] = []
        for (let zc = MZ - 2.6; zc - 1.5 > RZ0 + 1.0; zc -= 3.7) boothZ.push(zc)
        boothZ.forEach((zc) => {
          d(box(0.6, 1.0, 2.9, 0x3b1f5c), DX0 + 0.55, 0.5, zc)
          d(box(1.0, 0.45, 2.9, 0x6a2d8f), DX0 + 1.25, 0.23, zc)
          d(new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.5, 20), mat(0x1a1233)), DX0 + 2.7, 0.25, zc)
          d(new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.04, 20), new THREE.MeshStandardMaterial({ color: 0x241a3d, emissive: 0x3dd9ff, emissiveIntensity: 0.5 })), DX0 + 2.7, 0.52, zc)
          propRects.push({ x0: DX0 + 0.2, x1: DX0 + 1.8, z0: zc - 1.5, z1: zc + 1.5 }, { x0: DX0 + 2.15, x1: DX0 + 3.25, z0: zc - 0.55, z1: zc + 0.55 })
          ;[-0.85, 0.85].forEach((dz) => seatList.push({ x: DX0 + 1.35, z: zc + dz, face: Math.PI / 2, sit: true, zone: 'disco', approach: { x: DX0 + 3.9, z: zc + dz } }))
        })

        // Paredes del cuarto: derecha opaca; izquierda y frente de vidrio ahumado (para ver la fiesta) con una sola puerta
        const glassMat = new THREE.MeshStandardMaterial({ color: 0x2a1f4d, transparent: true, opacity: 0.2, roughness: 0.1, metalness: 0.3, depthWrite: false })
        const trims: THREE.MeshStandardMaterial[] = []
        const trim = (w: number, dd: number, x: number, z: number) => {
          const m = new THREE.MeshStandardMaterial({ color: 0x241a3d, emissive: 0xff3df0, emissiveIntensity: 0.15 })
          d(new THREE.Mesh(new THREE.BoxGeometry(w, 0.1, dd), m), x, WH + 0.05, z)
          trims.push(m)
        }
        d(box(0.16, 5.0, RLEN, 0x120d24), RX1 + 0.08, 2.5, RZC)
        d(box(0.05, 0.12, RLEN, 0xff3df0, glow(0xff3df0, 0.6)), RX1 - 0.02, 3.4, RZC)
        d(new THREE.Mesh(new THREE.BoxGeometry(0.06, WH, RLEN), glassMat), DX0, WH / 2, RZC)
        d(box(0.16, 0.45, RLEN, frameMat), DX0, 0.22, RZC)
        d(box(0.16, 0.2, RLEN, frameMat), DX0, WH - 0.1, RZC)
        for (let i = 0; i <= 4; i++) d(box(0.16, WH, 0.16, frameMat), DX0, WH / 2, RZ0 + (i * RLEN) / 4)
        trim(0.12, RLEN, DX0, RZC)
        ;[[DX0, doorX0], [doorX1, RX1]].forEach(([x0, x1]) => {
          d(new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, WH, 0.06), glassMat), (x0 + x1) / 2, WH / 2, RZ0)
          d(box(x1 - x0, 0.45, 0.16, frameMat), (x0 + x1) / 2, 0.22, RZ0)
          const n = Math.max(1, Math.round((x1 - x0) / 3.2))
          for (let i = 1; i < n; i++) d(box(0.16, WH, 0.16, frameMat), x0 + (i * (x1 - x0)) / n, WH / 2, RZ0)
        })
        d(box(RX1 - DX0, 0.2, 0.16, frameMat), (DX0 + RX1) / 2, WH - 0.1, RZ0)
        ;[doorX0, doorX1].forEach((x) => d(box(0.2, WH, 0.2, 0x3a2a52), x, WH / 2, RZ0))
        trim(RX1 - DX0, 0.12, (DX0 + RX1) / 2, RZ0)
        d(box(doorX1 - doorX0, 0.08, 0.1, 0xff3df0, glow(0xff3df0, 0.9)), dcx, 3.0, RZ0 - 0.1)
        ;[0.25, 0.5, 0.75].forEach((f) => d(box(DW, 0.14, 0.14, frameMat), dcx, WH + 0.05, RZ0 + f * RLEN))
        propRects.push(
          { x0: DX0 - 0.1, x1: DX0 + 0.1, z0: RZ0, z1: RZ1 },
          { x0: RX1, x1: RX1 + 0.2, z0: RZ0, z1: RZ1 },
          { x0: DX0, x1: doorX0, z0: RZ0 - 0.1, z1: RZ0 + 0.1 },
          { x0: doorX1, x1: RX1, z0: RZ0 - 0.1, z1: RZ0 + 0.1 },
        )

        // Fachada: de día el cuarto parece una bodega cerrada (paredes lisas, techo y puerta). Se desvanece al empezar la fiesta.
        const F = new THREE.Group()
        root.add(F)
        const fMats: THREE.MeshStandardMaterial[] = []
        const fm = (c: number) => {
          const m = new THREE.MeshStandardMaterial({ color: c, roughness: 0.85, transparent: true })
          fMats.push(m)
          return m
        }
        const fb = (w: number, h: number, dd: number, m: THREE.MeshStandardMaterial, x: number, y: number, z: number) => put(new THREE.Mesh(new THREE.BoxGeometry(w, h, dd), m), x, y, z, F)
        const wallM = fm(0xe9e4da)
        fb(0.2, WH, RLEN, wallM, DX0, WH / 2, RZC)
        fb(doorX0 - DX0, WH, 0.2, wallM, (DX0 + doorX0) / 2, WH / 2, RZ0)
        fb(RX1 - doorX1, WH, 0.2, wallM, (doorX1 + RX1) / 2, WH / 2, RZ0)
        fb(doorX1 - doorX0, 0.5, 0.2, wallM, dcx, WH - 0.25, RZ0)
        fb(doorX1 - doorX0, WH - 0.5, 0.12, fm(0x8a5a38), dcx, (WH - 0.5) / 2, RZ0)
        fb(DW + 0.3, 0.2, RLEN + 0.2, fm(0xd9d2c3), dcx, WH + 0.1, RZC)
        const pv = document.createElement('canvas')
        pv.width = 256
        pv.height = 64
        const pg = pv.getContext('2d')
        if (pg) {
          pg.fillStyle = '#f6efe0'
          pg.fillRect(0, 0, 256, 64)
          pg.fillStyle = '#5b4a35'
          pg.font = '700 34px system-ui, sans-serif'
          pg.textAlign = 'center'
          pg.textBaseline = 'middle'
          pg.fillText('ARCHIVO', 128, 34)
        }
        const plaqueMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(pv), transparent: true })
        const plaque = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.28), plaqueMat)
        plaque.rotation.y = Math.PI
        put(plaque, dcx, 2.35, RZ0 - 0.13, F)
        // Techo oscuro de la disco (solo se ve desde adentro, en el recorrido o viendo como un agente)
        const discoCeil = new THREE.Mesh(new THREE.PlaneGeometry(DW + 0.3, RLEN + 0.2), new THREE.MeshBasicMaterial({ color: 0x0b0718 }))
        discoCeil.rotation.x = Math.PI / 2
        put(discoCeil, dcx, WH + 0.16, RZC, walkGroup)
        D.visible = false
        discoDoor = { x0: doorX0 - 0.2, x1: doorX1 + 0.2, z0: RZ0 - 0.7, z1: RZ0 + 0.7 }

        // Asientos de la fiesta: el DJ, seis en el bar, seis en los reservados (arriba) y dieciséis bailando
        seatList.push({ x: dcx, z: MZ - 1.2, y: 0.2, face: Math.PI, dj: true, zone: 'disco', approach: { x: dcx + 2.3, z: MZ - 1.2 } })
        const nBar = Math.floor((barL - 0.6) / 1.15)
        for (let k = 0; k < nBar; k++) seatList.push({ x: barX - 1.1, z: barZ0 + 0.6 + k * 1.15, y: k % 2 === 0 ? 0.2 : undefined, face: k % 2 === 0 ? Math.PI / 2 : -Math.PI / 2, drink: true, stool: k % 2 === 0, zone: 'disco', approach: { x: barX - 2.1, z: barZ0 + 0.6 + k * 1.15 } })
        // Bailarines: una cuadrícula holgada; en las filas impares bailan en parejas, frente a frente
        const nCol = Math.max(4, Math.floor((TC * 1.35) / 1.5))
        const nRow = Math.max(3, Math.floor((TR * 1.35) / 1.3))
        for (let j = 0; j < nRow; j++) {
          const sz = pz + (j - (nRow - 1) / 2) * 1.3
          if (j % 2 === 1) {
            for (let i = 0; i + 1 < nCol; i += 2) {
              const cxp = px + (i + 0.5 - (nCol - 1) / 2) * 1.5 * 1.0
              seatList.push({ x: cxp - 0.42, z: sz, face: Math.PI / 2, pair: true, zone: 'disco', approach: { x: cxp - 0.42, z: sz - 0.9 } })
              seatList.push({ x: cxp + 0.42, z: sz, face: -Math.PI / 2, pair: true, zone: 'disco', approach: { x: cxp + 0.42, z: sz - 0.9 } })
            }
          } else {
            for (let i = 0; i < nCol; i++) {
              const sx2 = px + (i - (nCol - 1) / 2) * 1.5 + ((i * 7 + j * 3) % 5 - 2) * 0.1
              const sz2 = sz + ((i * 5 + j * 11) % 5 - 2) * 0.1
              seatList.push({ x: sx2, z: sz2, face: (i * 3 + j) % 4 === 0 ? Math.PI : 0, zone: 'disco', approach: { x: sx2, z: sz2 - 0.9 } })
            }
          }
        }
        partyCenter = { x: px, z: pz }
        // Humo de pista: manchas suaves que flotan y cambian de color
        const smokeCv = document.createElement('canvas')
        smokeCv.width = 128
        smokeCv.height = 128
        const sgx = smokeCv.getContext('2d')
        if (sgx) {
          const gr = sgx.createRadialGradient(64, 64, 4, 64, 64, 62)
          gr.addColorStop(0, 'rgba(255,255,255,0.9)')
          gr.addColorStop(1, 'rgba(255,255,255,0)')
          sgx.fillStyle = gr
          sgx.fillRect(0, 0, 128, 128)
        }
        const smokeTex = new THREE.CanvasTexture(smokeCv)
        const smoke = Array.from({ length: 14 }, (_, i) => {
          const m = new THREE.SpriteMaterial({ map: smokeTex, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, color: 0xffffff })
          const sp = new THREE.Sprite(m)
          sp.scale.setScalar(3.4 + (i % 3))
          const bx0 = px + (((i * 37) % 100) / 100 - 0.5) * TC * 1.35
          const bz0 = pz + (((i * 61) % 100) / 100 - 0.5) * TR * 1.35
          d(sp, bx0, 0.55 + (i % 4) * 0.25, bz0)
          return { sp, m, bx0, bz0, ph: i * 1.7 }
        })
        // Confeti
        const NC = 520
        const cPos = new Float32Array(NC * 3)
        const cCol = new Float32Array(NC * 3)
        const cVel = new Float32Array(NC * 2)
        const cGeo = new THREE.BufferGeometry()
        cGeo.setAttribute('position', new THREE.BufferAttribute(cPos, 3))
        cGeo.setAttribute('color', new THREE.BufferAttribute(cCol, 3))
        const cMat = new THREE.PointsMaterial({ size: 6, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 1, depthWrite: false })
        const confetti = new THREE.Points(cGeo, cMat)
        confetti.frustumCulled = false
        confetti.visible = false
        D.add(confetti)
        const tc = new THREE.Color()
        let cAge = 99
        let lastT = 0
        for (let i = 0; i < NC; i++) { cPos[i * 3 + 1] = -5; cVel[i * 2] = 0.9 + Math.random() * 1.3; cVel[i * 2 + 1] = Math.random() * 6.28 }
        confettiBurst = () => {
          for (let i = 0; i < NC; i++) {
            cPos[i * 3] = px + (Math.random() - 0.5) * TC * 1.35
            cPos[i * 3 + 1] = 4.2 + Math.random() * 1.6
            cPos[i * 3 + 2] = pz + (Math.random() - 0.5) * TR * 1.35
            tc.setHSL(Math.random(), 1, 0.6)
            cCol[i * 3] = tc.r
            cCol[i * 3 + 1] = tc.g
            cCol[i * 3 + 2] = tc.b
          }
          ;(cGeo.attributes.color as THREE.BufferAttribute).needsUpdate = true
          cAge = 0
          confetti.visible = true
          cMat.opacity = 1
        }
        loungeTickers.push((time) => {
          const a = partyAmt
          D.visible = a > 0.02
          F.visible = a < 0.98
          fMats.forEach((m) => { m.opacity = 1 - a })
          plaqueMat.opacity = 1 - a
          if (a > 0.05 && time - ledAt > 0.1) { ledAt = time; drawLed(time, a) }
          tiles.forEach(({ m, c, r }) => {
            const hue = (time * 0.22 + (c + r) * 0.11) % 1
            m.color.setHSL(hue, 0.9, 0.12 + 0.38 * a)
            m.emissive.setHSL(hue, 1, 0.5)
            m.emissiveIntensity = a * (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(time * 4 + c * 0.9 + r * 1.3)))
          })
          trims.forEach((m) => { m.emissive.setHSL((time * 0.15) % 1, 1, 0.5); m.emissiveIntensity = 0.15 + a * 0.85 })
          ball.rotation.y = time * (0.4 + a * 1.4)
          ballMat.emissiveIntensity = a * 0.55
          beams.forEach((b, i) => {
            b.g.rotation.z = Math.sin(time * 0.9 + i * 1.7) * 0.7
            b.g.rotation.x = Math.cos(time * 0.7 + i * 1.3) * 0.6
            b.mat.opacity = liteOn ? 0 : a * 0.16
          })
          lightA.intensity = liteOn ? a * 0.6 : a * 1.1
          lightB.intensity = liteOn ? 0 : a * 1.1
          lightC.intensity = liteOn ? 0 : a * 0.9
          spotA.intensity = liteOn ? 0 : a * 1.5
          spotB.intensity = liteOn ? 0 : a * 1.5
          spotA.target.position.set(px + Math.sin(time * 0.5) * 3.5, 0, pz + Math.cos(time * 0.37) * 2.2)
          spotB.target.position.set(px + Math.cos(time * 0.43) * 3.5, 0, pz + Math.sin(time * 0.31) * 2.2)
          const dtc = Math.min(0.1, Math.max(0, time - lastT))
          lastT = time
          bartenders.forEach((bp, i) => animatePerson(bp, 'bartend', time + i * 2.3, dtc, 0))
          records.forEach((r, i) => { r.rotation.y += dtc * (3.2 + i * 0.6) * a })
          leds.forEach((m, i) => { m.emissiveIntensity = a * (Math.sin(time * 8 + i * 0.9) * 0.5 + 0.5 > (i / 8) * 0.9 ? 1 : 0.08) })
          movers.forEach((mv) => {
            mv.g.rotation.z = Math.sin(time * 0.8 + mv.i * 1.3) * 0.55
            mv.g.rotation.x = Math.cos(time * 0.6 + mv.i * 0.9) * 0.5 - 0.1
            mv.beam.opacity = liteOn ? 0 : a * 0.16
          })
          smoke.forEach((m, i) => {
            m.sp.position.x = m.bx0 + Math.sin(time * 0.25 + m.ph) * 1.2
            m.sp.position.z = m.bz0 + Math.cos(time * 0.2 + m.ph) * 1.0
            m.m.opacity = liteOn ? 0 : a * 0.16
            m.m.color.setHSL((time * 0.05 + i * 0.07) % 1, 0.9, 0.55)
          })
          if (liteOn) confetti.visible = false
          else if (cAge < 16) {
            cAge += dtc
            for (let i = 0; i < NC; i++) {
              const y = cPos[i * 3 + 1]
              if (y > 0.07) {
                cPos[i * 3 + 1] = Math.max(0.07, y - cVel[i * 2] * dtc)
                cPos[i * 3] += Math.sin(time * 2 + cVel[i * 2 + 1]) * 0.5 * dtc
              }
            }
            ;(cGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true
            cMat.opacity = cAge > 12 ? Math.max(0, 1 - (cAge - 12) / 4) : 1
            if (cAge >= 16) confetti.visible = false
          }
          const flick = Math.sin(time * 23) > 0.93 ? 0.7 : 1
          neonMat.color.setScalar(0.33 + 0.67 * a * flick)
          barNeonMat.color.setScalar(0.33 + 0.67 * a)
          const pulse = 1 + a * 0.14 * Math.abs(Math.sin(time * 7.5))
          woofers.forEach((w) => w.scale.set(pulse, 1, pulse))
        })
      }
      lounge = { seats: seatList }
    }

    // ── Agencia completa: recepción con logo, sala de espera, credenzas con libros y una sala de juntas de vidrio ──
    {
      const canvasPlane = (w: number, h: number, cw: number, ch: number, draw: (g: CanvasRenderingContext2D) => void) => {
        const cv = document.createElement('canvas')
        cv.width = cw
        cv.height = ch
        const g = cv.getContext('2d')
        if (g) draw(g)
        return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), transparent: true }))
      }
      const rect = (cx: number, cz: number, w: number, dd: number) => propRects.push({ x0: cx - w / 2, x1: cx + w / 2, z0: cz - dd / 2, z1: cz + dd / 2 })
      const wallX = floor.maxX
      const sx = wallX - 0.65 // línea de muebles pegados a la pared derecha
      const z0 = floor.minZ + 1.6
      // Recepción: mostrador con logo, telón con el nombre y una recepcionista
      put(box(0.75, 1.08, 4.2, 0xf4efe4), sx - 0.9, 0.54, z0 + 2.1, root)
      put(box(0.95, 0.07, 4.4, 0x8a5a38), sx - 0.9, 1.11, z0 + 2.1, root)
      const logoFront = canvasPlane(3.6, 0.8, 1024, 230, (g) => {
        g.fillStyle = '#2f3b5c'
        g.font = '800 120px system-ui, sans-serif'
        g.textBaseline = 'middle'
        g.fillText('Corporación ISM Consulting', 30, 100, 970)
        g.fillStyle = '#b8863b'
        g.fillRect(34, 180, 380, 12)
      })
      logoFront.rotation.y = -Math.PI / 2
      put(logoFront, sx - 1.28, 0.58, z0 + 2.1, root)
      put(box(0.14, 1.9, 3.6, 0x2f3b5c), wallX - 0.2, 2.15, z0 + 2.1, root)
      const logoWall = canvasPlane(3.3, 1.5, 1024, 466, (g) => {
        g.fillStyle = '#ffffff'
        g.font = '800 150px system-ui, sans-serif'
        g.textBaseline = 'middle'
        g.textAlign = 'center'
        g.fillText('Corporación', 512, 170)
        g.fillText('Marin', 512, 330)
        g.fillStyle = '#b8863b'
        g.fillRect(352, 410, 320, 14)
      })
      logoWall.rotation.y = -Math.PI / 2
      put(logoWall, wallX - 0.29, 2.15, z0 + 2.1, root)
      put(box(0.5, 0.06, 0.5, 0x2a2e38), wallX - 0.45, 0.5, z0 + 2.1, root) // silla
      put(box(0.06, 0.5, 0.5, 0x2a2e38), wallX - 0.2, 0.78, z0 + 2.1, root)
      const recep = buildPerson({ ...specFor('recepcion', 0xb8863b, false, 'Lucía'), outfit: 'blouse', hairStyle: 'long' }, 2)
      recep.group.scale.multiplyScalar(1.1)
      recep.group.position.set(wallX - 0.85, 0, z0 + 2.1)
      recep.group.rotation.y = -Math.PI / 2
      root.add(recep.group)
      loungeTickers.push((time) => animatePerson(recep, 'type', time, 0.016, 0))
      rect(sx - 0.95, z0 + 2.1, 1.1, 4.6)
      plantAt(sx - 0.9, z0 - 0.4, 1.1)
      // Sala de espera: sofá, mesita con revistas y una planta alta
      const wz = z0 + 6.4
      put(box(0.9, 0.45, 2.4, 0x51657f), sx, 0.23, wz, root)
      put(box(0.3, 0.55, 2.4, 0x3f5069), sx + 0.3, 0.55, wz, root)
      put(box(0.6, 0.35, 1.1, 0xcdac78), sx - 1.05, 0.18, wz, root)
      put(box(0.34, 0.02, 0.24, 0xe5484d), sx - 1.05, 0.37, wz - 0.2, root)
      put(box(0.34, 0.02, 0.24, 0x2f6fe4), sx - 1.05, 0.39, wz + 0.2, root)
      rect(sx, wz, 1.5, 2.6)
      rect(sx - 1.05, wz, 0.8, 1.3)
      plantAt(sx - 0.1, wz + 2.0, 1.4)
      // Credenzas con libros, plantas y premios a lo largo de la pared
      const zEnd = floor.maxZ - 3.2
      let cz2 = wz + 4.6
      let ci = 0
      while (cz2 < zEnd) {
        put(box(0.55, 0.95, 2.6, 0xe9dfcc), sx, 0.48, cz2, root)
        put(box(0.62, 0.05, 2.7, 0x8a5a38), sx, 0.97, cz2, root)
        ;[0.5, 1.2].forEach((dz) => put(box(0.015, 0.8, 0.5, 0xd7ccb6), sx - 0.28, 0.48, cz2 + (dz - 0.85), root))
        if (ci % 3 === 0) { // libros
          ;[0x3d6bb3, 0xc0503a, 0x4f9e5f, 0xf2b84b, 0x8a5aa8, 0x2f3b5c].forEach((c, i) => put(box(0.06, 0.22 + (i % 3) * 0.04, 0.3, c), sx + 0.02, 1.12, cz2 - 0.9 + i * 0.1, root))
          put(new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.04, 12), mat(0xd4af37, { metalness: 0.6 })), sx, 1.02, cz2 + 0.6, root)
          put(new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.34, 10), mat(0xd4af37, { metalness: 0.6 })), sx, 1.2, cz2 + 0.6, root)
        } else if (ci % 3 === 1) { // plantas y un cartel enmarcado
          plantAt(sx, cz2 - 0.7, 0.9)
          const fr = box(0.05, 0.5, 0.7, 0x2a2e38)
          put(fr, sx + 0.2, 1.25, cz2 + 0.5, root)
          put(box(0.055, 0.42, 0.62, [0xf2b8a2, 0x9ec5e8, 0xbfe3b4][ci % 3 === 1 ? 0 : 1]), sx + 0.18, 1.25, cz2 + 0.5, root)
        } else { // árbol grande
          plantAt(sx, cz2, 1.7)
        }
        rect(sx, cz2, 0.8, 2.8)
        cz2 += 3.6
        ci++
      }

      // Sala de juntas: se busca un hueco libre en el piso y se arma un cubo de vidrio con mesa, sillas, pantalla y pizarra
      const zoneRects = plan.zones.map((zz) => ({ x0: zz.cx - zz.w / 2 - 1.6, x1: zz.cx + zz.w / 2 + 1.6, z0: zz.cz - zz.d / 2 - 1.6, z1: zz.cz + zz.d / 2 + 1.6 }))
      const X0m = floor.minX + 1.2 + DISCO_W
      const blockers: Rect[] = [
        ...zoneRects,
        { x0: plan.ceo.x - CEO_W / 2 - 2, x1: plan.ceo.x + CEO_W / 2 + 2, z0: plan.ceo.z - CEO_D / 2 - 2, z1: plan.ceo.z + CEO_D / 2 + 2 },
        { x0: X0m - 1.5, x1: X0m + LOUNGE_W + 1, z0: floor.maxZ - LOUNGE_D - 1.5, z1: floor.maxZ + 1 },
        { x0: floor.minX - 1, x1: floor.minX + DISCO_W + 0.8, z0: floor.maxZ - DISCO_D - 1.5, z1: floor.maxZ + 1 },
        { x0: wallX - 3.6, x1: wallX + 1, z0: floor.minZ - 1, z1: floor.maxZ + 1 },
        ...propRects.map((r) => ({ x0: r.x0 - 0.8, x1: r.x1 + 0.8, z0: r.z0 - 0.8, z1: r.z1 + 0.8 })),
      ]
      const MW = 8.2
      const MD = 6.6
      let best: { x: number; z: number; d: number } | null = null
      for (let gx = floor.minX + 2; gx < floor.maxX - 3; gx += 1) {
        for (let gz = floor.minZ + 3; gz < floor.maxZ - 3; gz += 1) {
          // se deja libre también una franja de 2,2 frente a la puerta (lado del frente) para poder llegar a ella
          const r: Rect = { x0: gx - MW / 2, x1: gx + MW / 2, z0: gz - MD / 2 - 2.2, z1: gz + MD / 2 }
          if (blockers.some((b) => r.x0 < b.x1 && r.x1 > b.x0 && r.z0 < b.z1 && r.z1 > b.z0)) continue
          const dist = Math.hypot(gx - fcx, gz - fcz)
          if (!best || dist < best.d) best = { x: gx, z: gz, d: dist }
        }
      }
      if (best) {
        const mx = best.x
        const mz = best.z
        const gm = new THREE.MeshStandardMaterial({ color: 0xcfeaff, transparent: true, opacity: 0.18, roughness: 0.05, metalness: 0.3, depthWrite: false })
        const MH = 3.0
        const fcol = 0x2f3b5c
        const doorW = 1.9
        // paredes de vidrio (la del frente deja una puerta) y marcos
        put(new THREE.Mesh(new THREE.BoxGeometry(MW, MH, 0.05), gm), mx, MH / 2, mz + MD / 2, root)
        put(new THREE.Mesh(new THREE.BoxGeometry(0.05, MH, MD), gm), mx - MW / 2, MH / 2, mz, root)
        put(new THREE.Mesh(new THREE.BoxGeometry(0.05, MH, MD), gm), mx + MW / 2, MH / 2, mz, root)
        const seg = (MW - doorW) / 2
        ;[-1, 1].forEach((sd) => put(new THREE.Mesh(new THREE.BoxGeometry(seg, MH, 0.05), gm), mx + sd * (doorW / 2 + seg / 2), MH / 2, mz - MD / 2, root))
        put(box(MW, 0.1, 0.1, fcol), mx, MH, mz + MD / 2, root)
        put(box(MW, 0.1, 0.1, fcol), mx, MH, mz - MD / 2, root)
        put(box(0.1, 0.1, MD, fcol), mx - MW / 2, MH, mz, root)
        put(box(0.1, 0.1, MD, fcol), mx + MW / 2, MH, mz, root)
        ;[[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([ax, az]) => put(box(0.1, MH, 0.1, fcol), mx + ax * MW / 2, MH / 2, mz + az * MD / 2, root))
        ;[-doorW / 2, doorW / 2].forEach((dx) => put(box(0.1, MH, 0.1, fcol), mx + dx, MH / 2, mz - MD / 2, root))
        // franja esmerilada a la altura de la vista
        put(box(MW, 0.35, 0.056, 0xffffff, { transparent: true, opacity: 0.35 }), mx, 1.3, mz + MD / 2, root)
        ;[-1, 1].forEach((sd) => put(box(seg, 0.35, 0.056, 0xffffff, { transparent: true, opacity: 0.35 }), mx + sd * (doorW / 2 + seg / 2), 1.3, mz - MD / 2, root))
        // mesa grande, sillas y pantalla (la mesa va corrida hacia el fondo para dejar un pasillo ancho desde la puerta)
        const tz = mz + 0.5
        put(box(4.2, 0.07, 1.5, 0xb88a5a), mx, 0.78, tz, root)
        ;[-1.8, 1.8].forEach((dx) => put(box(0.12, 0.76, 1.1, 0x2a2e38), mx + dx, 0.38, tz, root))
        for (let i = 0; i < 4; i++) {
          const cx = mx - 1.5 + i * 1.0
          ;[-1, 1].forEach((side) => {
            put(box(0.5, 0.07, 0.5, 0x3b5b8c), cx, 0.5, tz + side * 1.1, root)
            put(box(0.5, 0.5, 0.07, 0x3b5b8c), cx, 0.8, tz + side * 1.33, root)
            put(box(0.06, 0.46, 0.06, 0x2a2e38), cx, 0.24, tz + side * 1.1, root)
          })
        }
        put(box(0.1, 1.5, 2.8, 0x15171c), mx + MW / 2 - 0.4, 1.7, mz, root) // pantalla de pared
        put(box(0.02, 1.35, 2.6, 0x1d4f8a, { emissive: new THREE.Color(0x2b78c2), emissiveIntensity: 0.45 }), mx + MW / 2 - 0.46, 1.7, mz, root)
        // pizarra con notas adhesivas
        const board = canvasPlane(2.6, 1.3, 800, 400, (g) => {
          g.fillStyle = '#ffffff'
          g.fillRect(0, 0, 800, 400)
          g.fillStyle = '#2f3b5c'
          g.font = '700 38px system-ui, sans-serif'
          g.fillText('Ideas de la semana', 24, 50)
          const cols = ['#fff176', '#ff8a80', '#80d8ff', '#b9f6ca', '#ffd180']
          for (let i = 0; i < 18; i++) {
            g.fillStyle = cols[i % cols.length]
            g.fillRect(24 + (i % 6) * 126, 80 + Math.floor(i / 6) * 105, 100, 86)
            g.fillStyle = 'rgba(0,0,0,0.35)'
            g.fillRect(36 + (i % 6) * 126, 100 + Math.floor(i / 6) * 105, 76, 6)
            g.fillRect(36 + (i % 6) * 126, 118 + Math.floor(i / 6) * 105, 52, 6)
          }
        })
        board.rotation.y = Math.PI / 2
        put(board, mx - MW / 2 + 0.06, 1.7, mz, root)
        plantAt(mx - MW / 2 + 0.6, mz + MD / 2 - 0.6, 1.1)
        // obstáculos: mesa y sillas, y las paredes (la puerta queda libre)
        propRects.push(
          { x0: mx - 2.3, x1: mx + 2.3, z0: tz - 1.7, z1: tz + 1.7 },
          { x0: mx - MW / 2 - 0.1, x1: mx - MW / 2 + 0.1, z0: mz - MD / 2, z1: mz + MD / 2 },
          { x0: mx + MW / 2 - 0.1, x1: mx + MW / 2 + 0.1, z0: mz - MD / 2, z1: mz + MD / 2 },
          { x0: mx - MW / 2, x1: mx + MW / 2, z0: mz + MD / 2 - 0.1, z1: mz + MD / 2 + 0.1 },
          { x0: mx - MW / 2, x1: mx - doorW / 2, z0: mz - MD / 2 - 0.1, z1: mz - MD / 2 + 0.1 },
          { x0: mx + doorW / 2, x1: mx + MW / 2, z0: mz - MD / 2 - 0.1, z1: mz - MD / 2 + 0.1 },
        )
      }
    }

    // ── Rutas: los muebles son obstáculos y las personas los rodean ──
    const obstacles: Rect[] = [...propRects]
    plan.zones.forEach((z) => {
      const backLen = z.w * 0.82
      const wallZ = z.cz + z.d / 2 - 0.1
      obstacles.push({ x0: z.cx - backLen / 2, x1: z.cx + backLen / 2, z0: wallZ - 0.08, z1: wallZ + 0.08 })
      const sideLen = z.d * 0.62
      const sideZ = z.cz + (z.d - sideLen) / 2 - 0.1
      obstacles.push({ x0: z.cx + z.w / 2 - 0.18, x1: z.cx + z.w / 2 - 0.02, z0: sideZ - sideLen / 2, z1: sideZ + sideLen / 2 })
      obstacles.push({ x0: z.cx + z.w / 2 - 1.0, x1: z.cx + z.w / 2 - 0.4, z0: z.cz + z.d / 2 - 1.0, z1: z.cz + z.d / 2 - 0.4 })
      obstacles.push({ x0: z.cx - z.w / 2 + 0.4, x1: z.cx - z.w / 2 + 1.0, z0: z.cz + z.d / 2 - 1.0, z1: z.cz + z.d / 2 - 0.4 })
    })
    actors.forEach((o) => obstacles.push({ x0: o.wrap.position.x - 1.05, x1: o.wrap.position.x + 1.05, z0: o.wrap.position.z - 0.6, z1: o.wrap.position.z + 1.5 }))
    obstacles.push(
      { x0: plan.ceo.x - 2.1, x1: plan.ceo.x + 2.1, z0: plan.ceo.z - 0.5, z1: plan.ceo.z + 2.2 }, // escritorio y silla de Andrés
      { x0: plan.ceo.x + 2.1, x1: plan.ceo.x + 3.9, z0: plan.ceo.z - 2.0, z1: plan.ceo.z - 1.2 }, // sofá
      { x0: plan.ceo.x - CEO_W / 2, x1: plan.ceo.x + CEO_W / 2, z0: plan.ceo.z + CEO_D / 2 - 0.15, z1: plan.ceo.z + CEO_D / 2 + 0.15 }, // vidrio del fondo
      { x0: plan.ceo.x + CEO_W / 2 - 0.15, x1: plan.ceo.x + CEO_W / 2 + 0.15, z0: plan.ceo.z - CEO_D / 2, z1: plan.ceo.z + CEO_D / 2 }, // vidrio lateral
      { x0: floor.maxX - 1.6, x1: floor.maxX, z0: floor.maxZ - 1.6, z1: floor.maxZ },
      { x0: floor.minX, x1: floor.minX + 1.6, z0: floor.maxZ - 1.6, z1: floor.maxZ },
    )
    const nav = new NavGrid({ x0: floor.minX + 0.5, x1: floor.maxX - 0.6, z0: floor.minZ + 0.4, z1: floor.maxZ - 0.6 }, 0.5, obstacles, 0.3)
    const platformRect: Rect = { x0: plan.ceo.x - CEO_W / 2, x1: plan.ceo.x + CEO_W / 2, z0: plan.ceo.z - CEO_D / 2, z1: plan.ceo.z + CEO_D / 2 }

    // Pantalla: ANDRÉS MARÍN · CEO con los tres números
    let screenKey = ''
    const drawScreen = (c: CeoStats) => {
      const key = `${c.pending}|${c.problems}|${c.working}`
      if (key === screenKey) return
      screenKey = key
      const g = cv.getContext('2d')
      if (!g) return
      const W = cv.width, H = cv.height
      g.fillStyle = '#10182c'
      g.fillRect(0, 0, W, H)
      g.fillStyle = '#e8ecf6'
      g.font = '700 26px sans-serif'
      g.fillText('Dirección · Corporación ISM Consulting', 28, 46, W - 56)
      g.fillStyle = '#8d9ac0'
      g.font = '500 20px sans-serif'
      g.fillText('Lo que necesita tu decisión hoy', 28, 74)
      const items: [string, number, string][] = [['Por aprobar', c.pending, '#f2b84b'], ['Con problemas', c.problems, '#f0645c'], ['Trabajando', c.working, '#4fd18b']]
      items.forEach((it, i) => {
        const x = 28 + i * 242
        g.fillStyle = 'rgba(255,255,255,.06)'
        g.fillRect(x, 100, 226, 190)
        g.fillStyle = it[2]
        g.font = '800 96px sans-serif'
        g.fillText(String(it[1]), x + 18, 205)
        g.fillStyle = '#cdd5ea'
        g.font = '700 20px sans-serif'
        g.fillText(it[0], x + 18, 254)
      })
      g.fillStyle = c.problems ? '#f0645c' : '#4fd18b'
      g.font = '600 22px sans-serif'
      g.fillText(c.problems ? 'Hay agentes que necesitan atención' : 'Todo el sistema funciona bien', 28, 338)
      tex.needsUpdate = true
    }

    // Anillo bajo el agente seleccionado
    const selRing = new THREE.Mesh(new THREE.RingGeometry(0.85, 0.95, 40), new THREE.MeshBasicMaterial({ color: 0x5b6cff, transparent: true, opacity: 0.85, side: THREE.DoubleSide }))
    selRing.rotation.x = -Math.PI / 2
    selRing.visible = false
    scene.add(selRing)

    // Cámara orbitable con foco suave
    const focusOf = (k: string) => {
      if (k === 'ceo') return { tx: plan.ceo.x, tz: plan.ceo.z - 0.5, span: 20 }
      const z = plan.zones.find((q) => q.dept.id === k)
      if (z) return { tx: z.cx, tz: z.cz, span: Math.max(z.w, z.d) * 1.35 + 8 }
      return { tx: fcx, tz: fcz, span: (Math.max(fw, fd) + Math.min(fw, fd) * 0.5) * 0.98 }
    }
    // ── Recorrido en primera persona ──
    let walkOn = false
    let fpOn = false // recorrido libre o viendo por los ojos de un agente
    let followed: Actor | null = null
    const look = { yaw: 0, pitch: 0 }
    const fEye = new THREE.Vector3()
    const fDir = new THREE.Vector3()
    const tHead = new THREE.Vector3()
    const tDir = new THREE.Vector3()
    let followInit = false
    const me = { x: 0, z: 0, yaw: 0, pitch: 0, bob: 0, y: 1.65, placed: false }
    const keys = new Set<string>()
    const WALK_KEYS = ['w', 'a', 's', 'd', 'q', 'e', 'shift', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright']
    const onKey = (e: KeyboardEvent, down: boolean) => {
      if (!walkOn && !followed) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      const k = e.key.toLowerCase()
      if (k === 'escape') { if (down) exitRef.current?.(); return }
      if (followed && (k === 'arrowright' || k === 'arrowleft')) { e.preventDefault(); if (down) stepRef.current?.(k === 'arrowright' ? 1 : -1); return }
      if (!walkOn) return
      if (WALK_KEYS.includes(k)) { e.preventDefault(); if (down) keys.add(k); else keys.delete(k) }
    }
    const kd = (e: KeyboardEvent) => onKey(e, true)
    const ku = (e: KeyboardEvent) => onKey(e, false)
    const clearKeys = () => keys.clear()
    window.addEventListener('keydown', kd)
    window.addEventListener('keyup', ku)
    window.addEventListener('blur', clearKeys)
    let others: Pt[] = [] // dónde están los demás (para no atravesarlos)
    const blockedWalk = (x: number, z: number) => !nav.isFree({ x, z }) || others.some((q) => { const dd = Math.hypot(x - q.x, z - q.z); return dd < 0.62 && dd < Math.hypot(me.x - q.x, me.z - q.z) }) || (partyAmt < 0.6 && discoDoor !== null && inRect({ x, z }, discoDoor))
    let yaw = (Math.PI * 5) / 4 // se mira desde el lado en que las personas dan la cara
    let pitch = 0.6
    let lastFcs = ''
    let zoom = 1
    const pan = { x: 0, z: 0 } // desplazamiento libre de la vista
    let viewHNow = 20
    const panBy = (dxPx: number, dyPx: number) => {
      const upp = viewHNow / Math.max(1, host.clientHeight)
      const sp = Math.max(0.35, Math.sin(pitch))
      pan.x += -Math.cos(yaw) * dxPx * upp + -Math.sin(yaw) * (dyPx * upp) / sp
      pan.z += Math.sin(yaw) * dxPx * upp + -Math.cos(yaw) * (dyPx * upp) / sp
      const lim = Math.max(fw, fd) * 0.7
      pan.x = Math.max(-lim, Math.min(lim, pan.x))
      pan.z = Math.max(-lim, Math.min(lim, pan.z))
    }
    const camCmd = (c: string) => {
      const st = 40
      if (c === 'left') panBy(st, 0); else if (c === 'right') panBy(-st, 0)
      else if (c === 'up') panBy(0, st); else if (c === 'down') panBy(0, -st)
      else if (c === 'zin') zoom = Math.min(2.4, zoom * 1.15); else if (c === 'zout') zoom = Math.max(0.6, zoom / 1.15)
      else if (c === 'rotl') yaw += 0.2; else if (c === 'rotr') yaw -= 0.2
      else if (c === 'reset') { pan.x = 0; pan.z = 0; zoom = 1; yaw = (Math.PI * 5) / 4; pitch = 0.6 }
    }
    const onCamEvt = (e: Event) => camCmd((e as CustomEvent<string>).detail)
    window.addEventListener('office-cam', onCamEvt)
    let hover = false
    canvas.addEventListener('pointerenter', () => { hover = true })
    canvas.addEventListener('pointerleave', () => { hover = false })
    const camKey = (e: KeyboardEvent) => {
      if (!hover || walkOn || followed) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      const m: Record<string, string> = { arrowleft: 'left', a: 'left', arrowright: 'right', d: 'right', arrowup: 'up', w: 'up', arrowdown: 'down', s: 'down', q: 'rotl', e: 'rotr', '+': 'zin', '=': 'zin', '-': 'zout', '0': 'reset' }
      const c = m[e.key.toLowerCase()]
      if (c) { e.preventDefault(); camCmd(c) }
    }
    window.addEventListener('keydown', camKey)
    let dragRot = false
    canvas.addEventListener('contextmenu', (e) => e.preventDefault())
    const cur = { ...focusOf('all') }
    const pts = new Map<number, [number, number]>()
    let drag: { x: number; y: number } | null = null
    let pinch = 0
    const onDown = (e: PointerEvent) => { dragRot = e.button === 2 || e.shiftKey; canvas.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); drag = { x: e.clientX, y: e.clientY } }
    const onMove = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return
      pts.set(e.pointerId, [e.clientX, e.clientY])
      const v = Array.from(pts.values())
      if (v.length === 2) {
        const d = Math.hypot(v[0][0] - v[1][0], v[0][1] - v[1][1])
        if (pinch) zoom = Math.max(0.6, Math.min(2.4, (zoom * d) / pinch))
        pinch = d
        const mx = (v[0][0] + v[1][0]) / 2, my = (v[0][1] + v[1][1]) / 2
        if (drag && !walkOn && !followed) { panBy(mx - drag.x, my - drag.y) }
        drag = { x: mx, y: my }
        return
      }
      if (!drag) return
      if (followed) {
        look.yaw -= (e.clientX - drag.x) * 0.005
        look.pitch = Math.max(-1.0, Math.min(1.0, look.pitch - (e.clientY - drag.y) * 0.004))
        drag = { x: e.clientX, y: e.clientY }
        return
      }
      if (walkOn) {
        me.yaw -= (e.clientX - drag.x) * 0.005
        me.pitch = Math.max(-1.2, Math.min(1.2, me.pitch - (e.clientY - drag.y) * 0.004))
        drag = { x: e.clientX, y: e.clientY }
        return
      }
      if (dragRot) {
        yaw -= (e.clientX - drag.x) * 0.006
        pitch = Math.max(0.35, Math.min(1.1, pitch + (e.clientY - drag.y) * 0.004))
      } else panBy(e.clientX - drag.x, e.clientY - drag.y)
      drag = { x: e.clientX, y: e.clientY }
    }
    let downAt: [number, number] | null = null
    canvas.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY] })
    const ray = new THREE.Raycaster()
    const pick = (e: PointerEvent) => {
      if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return
      const r = canvas.getBoundingClientRect()
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera)
      const hit = (g: THREE.Object3D) => ray.intersectObject(g, true).length > 0
      if (hit(cg)) { selectRef.current('ceo', null); return }
      let best: { id: string; d: string; dist: number } | null = null
      for (const o of actors) {
        for (const g of [o.person.group, o.wrap]) {
          const h = ray.intersectObject(g, true)[0]
          if (h && (!best || h.distance < best.dist)) best = { id: o.id, d: o.deptId, dist: h.distance }
        }
      }
      if (best) selectRef.current(best.id, best.d)
      else closeRef.current() // tocar el piso vacío quita la selección (nombre, anillo y tarjeta)
    }
    const onUp = (e: PointerEvent) => { if (!fpOn) pick(e); pts.delete(e.pointerId); pinch = 0; drag = null }
    const onWheel = (e: WheelEvent) => { if (fpOn) { e.preventDefault(); return } if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); zoom = Math.max(0.6, Math.min(2.4, zoom * (e.deltaY < 0 ? 1.08 : 0.92))) }
    canvas.addEventListener('pointerdown', onDown)
    canvas.addEventListener('pointermove', onMove)
    canvas.addEventListener('pointerup', onUp)
    canvas.addEventListener('pointercancel', onUp)
    canvas.addEventListener('wheel', onWheel, { passive: false })

    let aspect = 1.6
    const resize = () => {
      const w = host.clientWidth
      const h = host.clientHeight
      renderer.setSize(w, h, false)
      aspect = w / Math.max(1, h)
      fpCam.aspect = aspect
      fpCam.updateProjectionMatrix()
    }
    const ro = new ResizeObserver(resize)
    ro.observe(host)
    resize()

    const tmp = new THREE.Vector3()
    const project = (x: number, y: number, z: number) => {
      tmp.set(x, y, z).project(camera)
      return { x: (tmp.x * 0.5 + 0.5) * host.clientWidth, y: (-tmp.y * 0.5 + 0.5) * host.clientHeight, back: tmp.z > 1 }
    }

    // Etiquetas sin pisarse: se acomodan de mayor a menor prioridad y las que chocan suben un poco.
    const labelItems: { el: HTMLElement; x: number; y: number; p: number }[] = []
    const smoothY = new Map<HTMLElement, number>()
    const pushLabel = (el: HTMLElement | null, x: number, y: number, z: number, p: number) => {
      if (!el) return
      const q = project(x, y, z)
      if (q.back) { el.style.display = 'none'; return }
      labelItems.push({ el, x: q.x, y: q.y, p })
    }
    const flushLabels = () => {
      labelItems.sort((a, b) => a.p - b.p)
      const placed: { x0: number; y0: number; x1: number; y1: number }[] = []
      labelItems.forEach((it) => {
        const w = it.el.offsetWidth || 70
        const h = 16
        let y = it.y
        for (let n = 0; n < 10; n++) {
          const hit = placed.find((r) => it.x - w / 2 < r.x1 && it.x + w / 2 > r.x0 && y - h < r.y1 && y > r.y0)
          if (!hit) break
          y = hit.y0 - 2
        }
        const prev = smoothY.get(it.el)
        const ny = prev === undefined || Math.abs(prev - y) > 120 ? y : prev + (y - prev) * 0.3
        smoothY.set(it.el, ny)
        placed.push({ x0: it.x - w / 2, y0: ny - h, x1: it.x + w / 2, y1: ny })
        it.el.style.left = `${it.x}px`
        it.el.style.top = `${ny}px`
        it.el.style.display = 'flex'
      })
      labelItems.length = 0
    }

    const poseOf = (s: AgentStatus): PersonPose => (s === 'work' ? 'type' : s === 'sleep' ? 'rest' : s === 'alert' ? 'help' : 'idle')

    // ── Caminatas ──
    const angDiff = (a: number, b: number) => {
      let d = (b - a + Math.PI) % (Math.PI * 2)
      if (d < 0) d += Math.PI * 2
      return d - Math.PI
    }
    const seatPt = (o: Actor): Pt => ({ x: o.wrap.position.x, z: o.wrap.position.z + 0.95 })
    const exitPt = (o: Actor): Pt => ({ x: o.wrap.position.x, z: o.wrap.position.z + 2.1 })
    const ceoFront = (dx: number): Pt => ({ x: plan.ceo.x + dx, z: plan.ceo.z - 1.7 })
    const restPose = (seat: LoungeSeat | null): PersonPose => (!seat ? 'lounge' : seat.dj ? 'dj' : seat.stool ? 'barsit' : seat.pair ? 'dancepair' : seat.drink ? 'coffee' : seat.sit ? 'lounge' : seat.zone === 'disco' ? 'dance' : seat.play ? (gameOn ? 'play' : 'stand') : 'lounge')
    const startTrip = (o: Actor, kind: Move['kind'], dest: Pt, face: number, wait: number): boolean => {
      if (o.mv || o.ghost) return false
      if (actors.filter((a) => a.mv && a.mv.stage !== 'rest').length >= 2) return false // nunca más de dos a la vez
      const path = nav.findPath(exitPt(o), dest)
      if (!path) return false
      o.mv = { kind, stage: 'stand', path, i: 0, t: 0, wait, face }
      return true
    }
    // ── Descanso: quien no trabaja se va al área de descanso y vuelve a su escritorio cuando le toca ──
    // Elige un asiento libre: en la fiesta el primero es el DJ y el resto se reparte (pista, bar y reservados);
    // el resto del tiempo, la sala de descanso.
    const pickSeat = (): number | undefined => {
      if (!lounge) return undefined
      const seats = lounge.seats
      const free = seats.map((sd, i) => (sd.by || !usable(sd) ? -1 : i)).filter((i) => i >= 0)
      if (free.length === 0) return undefined
      if (partyOn) {
        const dj = free.find((i) => seats[i].dj)
        if (dj !== undefined) return dj
        const r = Math.random()
        const kind = r < 0.18 ? 'bar' : r < 0.36 ? 'sit' : 'dance'
        let pool = free.filter((i) => (kind === 'bar' ? seats[i].drink : kind === 'sit' ? seats[i].sit : !seats[i].drink && !seats[i].sit && !seats[i].dj))
        if (pool.length === 0) pool = free
        if (kind === 'dance') {
          // Los primeros bailan cerca de la bola disco; la pista se va llenando hacia afuera.
          const dist = (i: number) => Math.hypot(seats[i].x - partyCenter.x, seats[i].z - partyCenter.z)
          pool = pool.sort((x, y) => dist(x) - dist(y)).slice(0, 8)
        }
        return pool[Math.floor(Math.random() * pool.length)]
      }
      // Si ya hay uno esperando en la mesa de ping-pong, el siguiente tiende a unirse para jugar.
      const playFree = free.filter((i) => seats[i].play)
      const waiting = seats.filter((sd) => sd.play && sd.by).length === 1
      return playFree.length > 0 && (waiting ? Math.random() < 0.5 : Math.random() < 0.12) ? playFree[0] : free[Math.floor(Math.random() * free.length)]
    }
    const startRest = (o: Actor): boolean => {
      if (!lounge || o.mv || (o.ghost && !partyOn)) return false
      const idx = pickSeat()
      if (idx === undefined) return false
      const seat = lounge.seats[idx]
      const path = nav.findPath(exitPt(o), seat.approach)
      if (!path) return false
      seat.by = o.id
      o.mv = { kind: 'rest', stage: 'stand', path, i: 0, t: 0, wait: 0, face: seat.face, seat: idx }
      return true
    }
    // Quien quedó en el lado equivocado (empezó o terminó la fiesta) camina directo a su nuevo lugar, sin pasar por el escritorio.
    const redirect = (o: Actor): boolean => {
      const m = o.mv
      if (!lounge || !m || m.kind !== 'rest') return false
      const idx = pickSeat()
      if (idx === undefined) return false
      const g = o.person.group
      const path = nav.findPath({ x: g.position.x, z: g.position.z }, lounge.seats[idx].approach)
      if (!path) return false
      if (m.seat !== undefined) delete lounge.seats[m.seat].by
      lounge.seats[idx].by = o.id
      o.mv = { kind: 'rest', stage: 'out', path, i: 0, t: 0, wait: 0, face: lounge.seats[idx].face, seat: idx }
      return true
    }
    // Al abrir la pantalla nadie vuelve a caminar desde cero: quien está descansando aparece ya sentado en su lugar.
    const settleNow = (o: Actor): boolean => {
      if (!lounge || o.mv || (o.ghost && !partyOn)) return false
      const ok = (sd: LoungeSeat) => !sd.by && usable(sd)
      let idx = -1
      if (partyOn) {
        idx = pickSeat() ?? -1
      } else {
        // Al cargar, los primeros en descansar aparecen jugando ping-pong (los dos lugares de pie van primero).
        idx = Math.random() < 0.4 ? lounge.seats.findIndex((sd) => sd.play && ok(sd)) : -1
        if (idx < 0) idx = lounge.seats.findIndex((sd) => !sd.play && ok(sd))
        if (idx < 0) idx = lounge.seats.findIndex((sd) => ok(sd))
      }
      if (idx < 0) return false
      const seat = lounge.seats[idx]
      seat.by = o.id
      const g = o.person.group
      g.parent?.remove(g)
      root.add(g)
      g.position.set(seat.x, seat.y ?? 0, seat.z)
      g.rotation.y = seat.face
      o.heading = seat.face
      o.person.stance = 0
      o.mv = { kind: 'rest', stage: 'rest', path: [], i: 0, t: 0, wait: 0, face: seat.face, seat: idx }
      return true
    }
    const wakeUp = (o: Actor) => {
      const m = o.mv
      if (!m || m.kind !== 'rest' || !lounge) return
      if (m.seat !== undefined) delete lounge.seats[m.seat].by
      m.wait = m.stage === 'rest' ? 0.6 : 0 // si ya estaba sentado, primero se levanta
      m.kind = 'wake'
      m.stage = 'wait'
      m.t = 0
    }
    const stepMove = (o: Actor, dt: number): { pose: PersonPose | null; speed: number } | null => {
      const m = o.mv
      if (!m) return null
      const g = o.person.group
      m.t += dt
      if (m.kind === 'rest' && m.stage === 'out' && lounge && m.seat !== undefined) {
        m.age = (m.age ?? 0) + dt
        if (m.age > 40) {
          const seat = lounge.seats[m.seat]
          g.position.set(seat.x, seat.y ?? 0, seat.z)
          g.rotation.y = seat.face
          o.heading = seat.face
          m.stage = 'rest'
          m.t = 0
          return { pose: restPose(seat), speed: 0 }
        }
      }
      if (m.stage === 'stand') {
        if (m.t > 0.55) {
          const sp = seatPt(o)
          g.parent?.remove(g)
          root.add(g)
          g.position.set(sp.x, 0, sp.z)
          g.rotation.y = Math.PI
          o.heading = Math.PI
          m.stage = 'out'
          m.i = 0
          m.t = 0
        }
        return { pose: 'stand', speed: 0 }
      }
      if (m.stage === 'out' || m.stage === 'back') {
        const target = m.path[m.i]
        const dx = target.x - g.position.x
        const dz = target.z - g.position.z
        const dist = Math.hypot(dx, dz)
        const step = (partyOn ? 3.4 : 2.0) * dt
        if (dist > 0.02) o.heading += angDiff(o.heading, Math.atan2(dx, dz)) * Math.min(1, dt * 9)
        if (dist <= step) {
          g.position.x = target.x
          g.position.z = target.z
          m.i++
          if (m.i >= m.path.length) {
            if (m.stage === 'out' && m.kind === 'rest') { m.stage = 'settle'; m.from = { x: g.position.x, z: g.position.z } }
            else m.stage = m.stage === 'out' ? 'wait' : 'sit'
            m.t = 0
          }
        } else {
          g.position.x += (dx / dist) * step
          g.position.z += (dz / dist) * step
        }
        const up = inRect({ x: g.position.x, z: g.position.z }, platformRect) ? PLATFORM_H : 0
        g.position.y += (up - g.position.y) * Math.min(1, dt * 8)
        g.rotation.y = o.heading
        return { pose: m.stage === 'out' && m.kind === 'deliver' ? 'deliver' : 'walk', speed: partyOn ? 1.6 : 1 }
      }
      if (m.stage === 'settle' && lounge && m.seat !== undefined && m.from) {
        const seat = lounge.seats[m.seat]
        const k = Math.min(1, m.t / 0.9)
        g.position.x = m.from.x + (seat.x - m.from.x) * k
        g.position.z = m.from.z + (seat.z - m.from.z) * k
        g.position.y += ((seat.y ?? 0) - g.position.y) * Math.min(1, dt * 8)
        o.heading += angDiff(o.heading, seat.face) * Math.min(1, dt * 8)
        g.rotation.y = o.heading
        if (m.t >= 0.9) { m.stage = 'rest'; m.t = 0 }
        return { pose: k < 0.6 ? 'stand' : seat.zone ? restPose(seat) : seat.play ? 'play' : 'lounge', speed: 0 }
      }
      if (m.stage === 'rest') {
        o.heading += angDiff(o.heading, m.face) * Math.min(1, dt * 6)
        g.rotation.y = o.heading
        const mySeat = lounge && m.seat !== undefined ? lounge.seats[m.seat] : null
        return { pose: restPose(mySeat), speed: 0 }
      }
      if (m.stage === 'wait') {
        o.heading += angDiff(o.heading, m.face) * Math.min(1, dt * 6)
        g.rotation.y = o.heading
        if (m.t > m.wait) {
          const cur = { x: g.position.x, z: g.position.z }
          const home = nav.findPath(cur, exitPt(o)) ?? [cur, exitPt(o)]
          m.path = [...home, seatPt(o)]
          m.i = 1
          m.stage = 'back'
          m.t = 0
        }
        return { pose: m.kind === 'coffee' ? 'coffee' : m.kind === 'help' ? 'wave' : 'stand', speed: 0 }
      }
      // sit: se acomoda en la silla mirando al monitor; las piernas se doblan solas
      o.heading += angDiff(o.heading, Math.PI) * Math.min(1, dt * 8)
      g.rotation.y = o.heading
      g.position.y += (0 - g.position.y) * Math.min(1, dt * 8)
      if (m.t > 0.6) {
        g.parent?.remove(g)
        o.seat.add(g)
        g.position.set(0, 0, 0)
        g.rotation.y = 0
        o.mv = undefined
        return null
      }
      return { pose: null, speed: 0 }
    }

    // ── Burbujas con lo que va pasando ──
    const bubbles: { el: HTMLDivElement; key: string; until: number }[] = []
    const bubble = (key: string, text: string, color: string, now: number) => {
      const layer = bubbleRef.current
      if (!layer || bubbles.length >= 3) return
      const el = document.createElement('div')
      el.textContent = text
      el.style.cssText = `position:absolute;transform:translate(-50%,-100%);background:#fff;border:1px solid #e5e7eb;border-left:3px solid ${color};border-radius:10px;padding:2px 8px;font:700 10px system-ui,sans-serif;color:#27304a;box-shadow:0 2px 8px rgba(0,0,0,.18);white-space:nowrap;display:none;`
      layer.appendChild(el)
      bubbles.push({ el, key, until: now + 4.5 })
    }
    const prev = new Map<string, AgentStatus>()
    let prevPending: number | null = null
    let nextCoffee = 0
    let nextShift = 0
    let nextQuip = 0
    let lastToast = -1
    const shortText = (t: string, n = 38) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)
    const onChange = (o: Actor, before: AgentStatus, now: AgentStatus, time: number) => {
      if (o.ghost || partyOn) return
      if (now === 'alert') {
        bubble(o.id, '¡Algo falló!', '#e5484d', time)
        startTrip(o, 'help', ceoFront(-1.4 + (o.id.length % 3) * 1.4), 0, 4)
      } else if (before === 'work' && now !== 'work') {
        bubble(o.id, 'Listo ✓', '#2f9e63', time)
        const next = o.id.endsWith('-research') ? 'writer' : o.id.endsWith('-writer') ? 'checker' : null
        if (next) {
          const tgt = actors.find((a) => a.deptId === o.deptId && a.id.endsWith(`-${next}`))
          if (tgt) startTrip(o, 'deliver', exitPt(tgt), Math.PI, 1.8)
        } else if (o.id.endsWith('-checker') || o.id.endsWith('-analyst')) {
          startTrip(o, 'deliver', ceoFront(o.id.endsWith('-analyst') ? 1.4 : -1.0), 0, 2)
        }
      } else if (now === 'work') {
        bubble(o.id, shortText(o.a.doing || 'Trabajando…'), '#3b6cff', time)
      }
    }
    let last = performance.now()
    let placed = false
    let prevPartyOn = false
    let prevMin: number | null = null
    let nextBurst = 0
    let walkTick = 0

    let raf = 0
    const frame = (t: number) => {
      raf = requestAnimationFrame(frame)
      const time = t / 1000
      const dt = Math.min(0.1, Math.max(0.001, (t - last) / 1000))
      last = t
      const { statusOf: st, selectedId: sel, focus: fcs, ceo: cs } = live.current
      partyOn = live.current.party || isPartyTime(live.current.minutes)
      // Modo ligero: resolución normal, sin sombras y menos efectos
      if (!!live.current.lite !== liteOn) {
        liteOn = !!live.current.lite
        renderer.setPixelRatio(liteOn ? 1 : Math.min(window.devicePixelRatio || 1, 2))
        renderer.setSize(host.clientWidth, host.clientHeight, false)
        renderer.shadowMap.enabled = !liteOn
        sun.castShadow = !liteOn
        scene.traverse((o) => {
          const mm = o as THREE.Mesh
          if (mm.isMesh) { if (mm.userData.cs === undefined) mm.userData.cs = mm.castShadow; mm.castShadow = !liteOn && !!mm.userData.cs; const mt = mm.material as THREE.Material | THREE.Material[]; if (Array.isArray(mt)) mt.forEach((x) => { x.needsUpdate = true }); else if (mt) mt.needsUpdate = true }
        })
      }
      // Entrar o salir del recorrido libre, o de "ver como un agente"
      const wantWalk = !!live.current.walk
      const fo = live.current.followId ? actors.find((a) => a.id === live.current.followId && !a.ghost) ?? null : null
      if (fo !== followed) {
        if (followed) followed.person.group.visible = true
        followed = fo
        followInit = false
        look.yaw = 0
        look.pitch = 0
        if (fo) fo.person.group.visible = false // su propio cuerpo no se ve desde sus ojos
      }
      if (wantWalk && !walkOn) {
        walkOn = true
        keys.clear()
        if (!me.placed) {
          const sp = nav.nearestFreePt({ x: fcx, z: floor.minZ + 3.5 }) ?? { x: fcx, z: floor.minZ + 3.5 }
          me.x = sp.x
          me.z = sp.z
          me.yaw = 0
          me.pitch = -0.05
          me.placed = true
        }
      } else if (!wantWalk && walkOn) {
        walkOn = false
        keys.clear()
      }
      const nowFp = walkOn || !!followed
      if (nowFp && !fpOn) Object.values(labelRefs.current).forEach((el) => { if (el) el.style.display = 'none' })
      fpOn = nowFp
      walkGroup.visible = fpOn
      // Confeti: al empezar la fiesta, al pasar de 11 PM a las 12 y cada rato
      if (partyOn && !prevPartyOn) confettiBurst()
      if (partyOn && prevMin !== null && prevMin - live.current.minutes > 1000) confettiBurst() // cruzó la medianoche
      if (partyOn) { if (time > nextBurst) { if (nextBurst > 0) confettiBurst(); nextBurst = time + 75 } } else nextBurst = 0
      prevPartyOn = partyOn
      prevMin = live.current.minutes
      const isNightNow = live.current.party || live.current.minutes >= 23 * 60 || live.current.minutes < 7 * 60
      partyAmt += ((partyOn ? 1 : 0) - partyAmt) * Math.min(1, dt * 2)
      nightAmt += ((isNightNow ? 1 : 0) - nightAmt) * Math.min(1, dt * 2)
      // De noche la oficina se oscurece (y más aún en la fiesta).
      ;(scene.background as THREE.Color).copy(bgDay).lerp(bgNight, nightAmt)
      hemi.intensity = 0.8 - 0.45 * nightAmt + 0.22 * partyAmt
      sun.intensity = 0.75 - 0.5 * nightAmt
      if (!placed) {
        placed = true
        actors.forEach((a) => { if (st(a.id) === 'sleep') settleNow(a) })
      }

      const f = focusOf(fcs)
      cur.tx += (f.tx - cur.tx) * 0.1
      cur.tz += (f.tz - cur.tz) * 0.1
      cur.span += (f.span - cur.span) * 0.1
      const viewH = Math.max(cur.span * 0.5 + 1.5, (cur.span * 0.76) / aspect) / zoom
      viewHNow = viewH
      camera.left = (-viewH * aspect) / 2
      camera.right = (viewH * aspect) / 2
      camera.top = viewH / 2
      camera.bottom = -viewH / 2
      camera.updateProjectionMatrix()
      const R = 80
      if (lastFcs !== fcs) { lastFcs = fcs; pan.x = 0; pan.z = 0 }
      const ox = cur.tx + pan.x, oz = cur.tz + pan.z
      camera.position.set(ox + Math.sin(yaw) * Math.cos(pitch) * R, Math.sin(pitch) * R, oz + Math.cos(yaw) * Math.cos(pitch) * R)
      camera.lookAt(ox, 0.8, oz)

      actors.forEach((o) => {
        const s = st(o.id)
        const before = prev.get(o.id)
        if (before !== undefined && before !== s) onChange(o, before, s, time)
        prev.set(o.id, s)
        const trip = stepMove(o, dt)
        animatePerson(o.person, trip?.pose ?? poseOf(s), time, dt, trip?.speed ?? 0)
        // La pantalla se enciende cuando trabaja y parpadea en rojo si algo falla.
        const em = o.screen.material
        if (s === 'work') { em.emissive.setHex(0x7ab8ff); em.emissiveIntensity = 0.75 + Math.sin(time * 7) * 0.1 }
        else if (s === 'alert') { em.emissive.setHex(0xff5b5b); em.emissiveIntensity = Math.sin(time * 6) > 0 ? 0.8 : 0.15 }
        else { em.emissive.setHex(0x000000); em.emissiveIntensity = 1 }
        const away = !!o.mv && o.mv.stage !== 'stand'
        o.zz.visible = s === 'sleep' && !o.mv
        if (o.zl) {
          const resting = o.mv?.stage === 'rest' && o.mv.kind === 'rest' && !(lounge && o.mv.seat !== undefined && lounge.seats[o.mv.seat].zone === 'disco')
          o.zl.visible = resting
          if (resting) o.zl.position.set(o.person.group.position.x + 0.15, 1.75 + Math.sin(time * 2) * 0.06, o.person.group.position.z)
        }
        o.zz.position.y = 1.95 + Math.sin(time * 2) * 0.06
        o.ex.visible = s === 'alert' && !o.mv
        o.ex.position.y = 2.15 + Math.abs(Math.sin(time * 6)) * 0.1
        const el = labelRefs.current[o.id]
        if (el) {
          const here = away && o.mv?.stage !== 'sit' ? o.person.group.position : null
          if (!fpOn) pushLabel(el, here ? here.x : o.wrap.position.x, 2.3 + (here ? here.y : 0), here ? here.z : o.wrap.position.z + 0.95, sel === o.id ? 0 : s === 'alert' ? 1 : s === 'work' ? 2 : s === 'sleep' ? 3 : 4)
          el.dataset.status = s
          el.dataset.sel = sel === o.id ? '1' : '0'
          el.style.opacity = fcs === 'all' || fcs === o.deptId ? '' : '0.4'
        }
      })
      loungeTickers.forEach((fn) => fn(time))
      animatePerson(ceoPerson, 'type', time + 4, dt)
      if (prevPending !== null && cs.pending > prevPending) bubble('ceo', `Tienes ${cs.pending} por aprobar`, '#d6a23b', time)
      prevPending = cs.pending
      // Descanso: quien no trabaja va al área de descanso y quien vuelve a trabajar regresa a su escritorio.
      // Se hace de a poco (uno cada ~0,7 s y máximo 4 caminando) para que se vea natural.
      if (lounge && time > nextShift) {
        const walking = actors.filter((a) => a.mv && a.mv.stage !== 'rest').length
        if (walking < (partyOn ? 14 : 4)) {
          const resting = (a: Actor) => a.mv?.kind === 'rest' && (a.mv.stage === 'out' || a.mv.stage === 'settle' || a.mv.stage === 'rest')
          // 1) quien vuelve a trabajar se levanta; 2) quien quedó en el lado equivocado va directo a su nuevo lugar
          const wake = actors.find((a) => resting(a) && st(a.id) !== 'sleep')
          const wrong = actors.find((a) => resting(a) && st(a.id) === 'sleep' && a.mv!.seat !== undefined && !usable(lounge!.seats[a.mv!.seat]))
          if (wake) { wakeUp(wake); nextShift = time + (partyOn ? 0.15 : 0.5) }
          else if (wrong && redirect(wrong)) nextShift = time + (partyOn ? 0.15 : 0.5)
          else {
            // El primero que no pueda ir (sin lugar o sin camino) no bloquea a los demás.
            // Si alguien no encuentra camino hasta la fiesta, aparece directo en su lugar: nadie se queda sentado
            const go = actors.filter((a) => (!a.ghost || partyOn) && !a.mv && st(a.id) === 'sleep').find((a) => startRest(a) || (partyOn && settleNow(a)))
            nextShift = time + (go ? (partyOn ? 0.15 : 0.7) : 1.5)
          }
        }
      }
      // Brindis: cada 14 s, todos los que tienen vaso lo levantan; uno de ellos dice "¡Salud!"
      if (lounge && partyOn) {
        const tb = Math.floor(time / 14)
        if (tb !== lastToast && time % 14 < 1.2) {
          lastToast = tb
          const cups = actors.filter((a) => a.mv?.kind === 'rest' && a.mv.stage === 'rest' && a.mv.seat !== undefined && (lounge!.seats[a.mv.seat].drink || lounge!.seats[a.mv.seat].zone === 'disco') && a.person.cup.visible)
          if (cups.length) bubble(cups[Math.floor(Math.random() * cups.length)].id, TOAST_LINES[tb % TOAST_LINES.length], '#f2b84b', time)
        }
      }
      // Fiesta: de vez en cuando alguien dice una tontería (el DJ, lo suyo).
      if (lounge && partyOn) {
        if (time > nextQuip) {
          nextQuip = time + 4 + Math.random() * 5
          const dancers = actors.filter((a) => a.mv?.kind === 'rest' && a.mv.stage === 'rest' && a.mv.seat !== undefined && lounge!.seats[a.mv.seat].zone === 'disco')
          if (dancers.length) {
            const who = dancers[Math.floor(Math.random() * dancers.length)]
            const ws = lounge.seats[who.mv!.seat!]
            const lines = ws.dj ? DJ_LINES : ws.pair ? PAIR_LINES : who.person.seed % 5 === 2 ? SELFIE_LINES : who.person.seed % 6 === 1 ? TIPSY_LINES : PARTY_LINES
            bubble(who.id, lines[Math.floor(Math.random() * lines.length)], '#d946ef', time)
          }
        }
      }
      // Café de vez en cuando: nunca más de dos personas caminando a la vez
      if (coffeePoint) {
        if (nextCoffee === 0) nextCoffee = time + 12 + Math.random() * 18
        if (time > nextCoffee) {
          nextCoffee = time + 40 + Math.random() * 50
          const pool = actors.filter((a) => !a.ghost && !a.mv && st(a.id) === 'work')
          if (pool.length) startTrip(pool[Math.floor(Math.random() * pool.length)], 'coffee', coffeePoint, 0, 4.5)
        }
      }
      const ceoEl = labelRefs.current.ceo
      if (ceoEl && !fpOn) { pushLabel(ceoEl, plan.ceo.x, PLATFORM_H + 2.4, plan.ceo.z + 1.5, 1); ceoEl.dataset.sel = sel === 'ceo' ? '1' : '0' }
      flushLabels()
      // Tarjeta del agente elegido: flota encima de su etiqueta, sin salirse del cuadro.
      const pop = popRef.current
      if (pop) {
        const selLabel = sel ? labelRefs.current[sel] : null
        if (selLabel && selLabel.style.display !== 'none') {
          const pw = pop.offsetWidth || 260
          const ph = pop.offsetHeight || 140
          const lx = parseFloat(selLabel.style.left || '0')
          const ly = parseFloat(selLabel.style.top || '0') - selLabel.offsetHeight - 8
          const x = Math.max(8 + pw / 2, Math.min(host.clientWidth - 8 - pw / 2, lx))
          const y = Math.max(8 + ph, Math.min(host.clientHeight - 8, ly))
          pop.style.left = `${x}px`
          pop.style.top = `${y}px`
          pop.style.visibility = 'visible'
        } else pop.style.visibility = 'hidden'
      }
      for (let b = bubbles.length - 1; b >= 0; b--) {
        const bb = bubbles[b]
        const lab = labelRefs.current[bb.key]
        if (time > bb.until || !lab) { bb.el.remove(); bubbles.splice(b, 1); continue }
        if (lab.style.display === 'none') { bb.el.style.display = 'none'; continue }
        bb.el.style.display = 'block'
        bb.el.style.left = lab.style.left
        bb.el.style.top = `${parseFloat(lab.style.top || '0') - lab.offsetHeight - 3}px`
        bb.el.style.opacity = String(Math.min(1, (bb.until - time) / 0.6))
      }
      drawScreen(cs)

      const selActor = actors.find((a) => a.id === sel)
      if (selActor) {
        selRing.visible = true
        const gp = selActor.mv && selActor.mv.stage !== 'sit' && selActor.mv.stage !== 'stand' ? selActor.person.group.position : null
        selRing.position.set(gp ? gp.x : selActor.wrap.position.x, 0.06 + (gp ? gp.y : 0), gp ? gp.z : selActor.wrap.position.z + 0.95)
        selRing.scale.setScalar(1 + Math.sin(time * 3) * 0.05)
      } else if (sel === 'ceo') {
        selRing.visible = true
        selRing.position.set(plan.ceo.x, PLATFORM_H + 0.06, plan.ceo.z + 1.5)
        selRing.scale.setScalar(1 + Math.sin(time * 3) * 0.05)
      } else selRing.visible = false

      // Recorrido: caminar con teclado o joystick, chocar con muebles y paredes, y mirar con el mouse o el dedo
      if (walkOn) {
        const jy = joyRef.current
        others = []
        for (const o of actors) {
          if (!o.mv && o.person.group.parent === o.seat) continue // los sentados en su escritorio ya están tras el mueble
          o.person.group.getWorldPosition(tHead)
          others.push({ x: tHead.x, z: tHead.z })
        }
        const run = keys.has('shift') ? 1.8 : 1
        let fwd = (keys.has('w') || keys.has('arrowup') ? 1 : 0) - (keys.has('s') || keys.has('arrowdown') ? 1 : 0) + jy.y
        let str = (keys.has('d') ? 1 : 0) - (keys.has('a') ? 1 : 0) + jy.x
        me.yaw += ((keys.has('arrowleft') || keys.has('q') ? 1 : 0) - (keys.has('arrowright') || keys.has('e') ? 1 : 0)) * 1.9 * dt
        const len = Math.hypot(fwd, str)
        if (len > 1) { fwd /= len; str /= len }
        const sp = 3.4 * run * dt
        const dx = (Math.sin(me.yaw) * fwd - Math.cos(me.yaw) * str) * sp
        const dz = (Math.cos(me.yaw) * fwd + Math.sin(me.yaw) * str) * sp
        if (dx && !blockedWalk(me.x + dx, me.z)) me.x += dx
        if (dz && !blockedWalk(me.x, me.z + dz)) me.z += dz
        const moving = Math.min(1, len)
        me.bob += dt * 9 * run * moving
        const onPlatform = inRect({ x: me.x, z: me.z }, platformRect)
        const eye = 1.65 + (onPlatform ? PLATFORM_H : 0) + Math.sin(me.bob) * 0.035 * moving
        me.y += (eye - me.y) * Math.min(1, dt * 10)
        const cp = Math.cos(me.pitch)
        fpCam.position.set(me.x, me.y, me.z)
        fpCam.lookAt(me.x + Math.sin(me.yaw) * cp, me.y + Math.sin(me.pitch), me.z + Math.cos(me.yaw) * cp)
        // A quién estás mirando (el nombre aparece en el centro de abajo)
        walkTick++
        if (walkTick % 6 === 0 && lookRef.current) {
          fpCam.updateMatrixWorld()
          ray.setFromCamera(new THREE.Vector2(0, 0), fpCam)
          let best: { name: string; dist: number } | null = null
          for (const o of actors) {
            if (o.ghost) continue
            const h = ray.intersectObject(o.person.group, true)[0]
            if (h && h.distance < 7 && (!best || h.distance < best.dist)) best = { name: o.a.name, dist: h.distance }
          }
          const hc = ray.intersectObject(cg, true)[0]
          if (hc && hc.distance < 8 && (!best || hc.distance < best.dist)) best = { name: 'Dirección · Corporación ISM Consulting', dist: hc.distance }
          lookRef.current.textContent = best && !live.current.hideNames ? best.name : ''
          lookRef.current.style.opacity = best && !live.current.hideNames ? '1' : '0'
        }
      }
      // Ver como un agente: la cámara va pegada a sus ojos y copia hacia dónde mira
      if (followed && !walkOn) {
        const g = followed.person.group
        followed.person.head.getWorldPosition(tHead)
        followed.person.head.getWorldDirection(tDir)
        g.getWorldDirection(fDir) // dirección del cuerpo (para no marearse con el movimiento de la cabeza)
        tDir.lerp(fDir, 0.4).normalize()
        // un poquito adelante de la cara para no ver "por dentro" de la cabeza
        tHead.addScaledVector(fDir, 0.2)
        tHead.y += 0.03
        if (!followInit) { fEye.copy(tHead); fDir.copy(tDir); followInit = true }
        else { fEye.lerp(tHead, Math.min(1, dt * 14)); fDir.lerp(tDir, Math.min(1, dt * 7)).normalize() }
        const baseYaw = Math.atan2(fDir.x, fDir.z) + look.yaw
        const basePitch = Math.max(-1.2, Math.min(1.2, Math.asin(Math.max(-1, Math.min(1, fDir.y))) + look.pitch))
        const cp = Math.cos(basePitch)
        fpCam.position.copy(fEye)
        fpCam.lookAt(fEye.x + Math.sin(baseYaw) * cp, fEye.y + Math.sin(basePitch), fEye.z + Math.cos(baseYaw) * cp)
      }
      renderer.render(scene, fpOn ? fpCam : camera)
    }
    raf = requestAnimationFrame(frame)

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointercancel', onUp)
      canvas.removeEventListener('wheel', onWheel)
      window.removeEventListener('office-cam', onCamEvt)
      window.removeEventListener('keydown', camKey)
      window.removeEventListener('keydown', kd)
      window.removeEventListener('keyup', ku)
      window.removeEventListener('blur', clearKeys)
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh
        mesh.geometry?.dispose?.()
        const mt = mesh.material as THREE.Material | THREE.Material[] | undefined
        if (Array.isArray(mt)) mt.forEach((x) => x.dispose())
        else mt?.dispose?.()
      })
      renderer.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [structure])

  // Contenido de la tarjeta flotante del agente (o de Andrés) elegido.
  const short = (t: string, n = 150) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)
  let popContent: { title: string; subtitle: string; status: string; pill: string; text: string; href?: string; cta: string } | null = null
  if (selectedId === 'ceo') {
    popContent = {
      title: 'Dirección',
      subtitle: 'Corporación ISM Consulting · oficina de cristal',
      status: 'En su puesto',
      pill: 'bg-emerald-100 text-emerald-700',
      text: `${ceo.pending} por aprobar · ${ceo.problems} con problemas · ${ceo.working} trabajando`,
      href: '/dashboard',
      cta: 'Abrir el Dashboard',
    }
  } else if (selectedId) {
    const found = departments.flatMap((d) => d.agents.map((a) => ({ a, d }))).find((x) => x.a.id === selectedId)
    if (found) {
      const stt = statusOf(found.a.id)
      popContent = {
        title: found.a.name,
        subtitle: `${found.a.role} · ${found.d.name}`,
        status: stt === 'work' ? 'Trabajando' : stt === 'alert' ? 'Necesita atención' : stt === 'ghost' ? 'Puesto libre' : 'Fuera de horario',
        pill: stt === 'work' ? 'bg-emerald-100 text-emerald-700' : stt === 'alert' ? 'bg-red-100 text-red-700' : 'bg-zinc-100 text-zinc-600',
        text: short(stt === 'work' && found.a.doing ? found.a.doing : found.a.lastReport),
        href: stt === 'ghost' ? undefined : found.a.href,
        cta: 'Abrir su trabajo',
      }
    }
  }

  const followName = followId ? departments.flatMap((d) => d.agents).find((a) => a.id === followId)?.name ?? '' : ''

  return (
    <div ref={hostRef} className="relative h-full w-full overflow-hidden rounded-xl bg-[#dfe9f2]">
      <canvas ref={canvasRef} className="absolute inset-0 block h-full w-full cursor-grab touch-none active:cursor-grabbing" aria-label="Oficina con las áreas de cada departamento y la oficina de Dirección" />
      {followId && !walk && (
        <div className="pointer-events-none absolute inset-0 select-none">
          <div className="pointer-events-auto absolute left-3 top-3 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-2 rounded-lg bg-black/65 px-3 py-2 text-[11px] font-semibold text-white backdrop-blur">
            <span>🎥 Viendo como <b>{followName}</b> · arrastra para mirar alrededor</span>
            <button type="button" onClick={() => stepRef.current?.(-1)} className="rounded-md bg-white/90 px-2 py-0.5 text-[11px] font-bold text-zinc-900">◀</button>
            <button type="button" onClick={() => stepRef.current?.(1)} className="rounded-md bg-white/90 px-2 py-0.5 text-[11px] font-bold text-zinc-900">Siguiente ▶</button>
            <button type="button" onClick={() => exitRef.current?.()} className="rounded-md bg-white px-2 py-0.5 text-[11px] font-bold text-zinc-900">Salir (Esc)</button>
          </div>
        </div>
      )}
      {walk && (
        <div className="pointer-events-none absolute inset-0 select-none">          <div className="pointer-events-auto absolute left-3 top-3 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-2 rounded-lg bg-black/65 px-3 py-2 text-[11px] font-semibold text-white backdrop-blur">
            <span>🚶 Recorrido · <b>W A S D</b> o flechas caminan · arrastra para mirar · <b>Shift</b> corre</span>
            <button type="button" onClick={() => exitRef.current?.()} className="rounded-md bg-white px-2 py-0.5 text-[11px] font-bold text-zinc-900">Salir (Esc)</button>
          </div>
          <div className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/70 ring-1 ring-black/30" />
          <div ref={lookRef} className="absolute bottom-24 left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-3 py-1 text-xs font-bold text-white opacity-0 transition-opacity" />
          <div
            ref={padRef}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); moveJoy(e) }}
            onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) moveJoy(e) }}
            onPointerUp={stopJoy}
            onPointerCancel={stopJoy}
            className="pointer-events-auto absolute bottom-5 left-5 h-28 w-28 touch-none rounded-full border border-white/40 bg-black/35 backdrop-blur"
          >
            <div ref={knobRef} className="absolute left-1/2 top-1/2 -ml-6 -mt-6 h-12 w-12 rounded-full bg-white/80 shadow" />
          </div>
        </div>
      )}
      <div className="pointer-events-none absolute inset-0">
        <div ref={bubbleRef} className="pointer-events-none absolute inset-0 overflow-hidden" />
        {departments.flatMap((d) => d.agents.map((a) => (
          <button
            key={a.id}
            ref={(el) => { labelRefs.current[a.id] = el }}
            type="button"
            onClick={() => onSelect(a.id, d.id)}
            className={`${hideNames ? 'invisible ' : ''}office-label pointer-events-auto absolute flex -translate-x-1/2 -translate-y-full items-center gap-1 whitespace-nowrap rounded-full border border-zinc-300 bg-white/95 py-px pl-1.5 pr-2 text-[9px] font-bold leading-tight text-zinc-800 shadow-sm data-[sel='1']:border-indigo-500 data-[sel='1']:ring-2 data-[sel='1']:ring-indigo-300/70`}
          >
            <span className="office-dot h-1.5 w-1.5 rounded-full bg-zinc-400" />
            {a.name}{a.status === 'ghost' ? ' · pronto' : ''}
          </button>
        )))}
        {popContent && !walk && (
          <div
            ref={popRef}
            className="pointer-events-auto absolute w-[260px] -translate-x-1/2 -translate-y-full rounded-xl border border-zinc-200 bg-white p-3 text-zinc-800 shadow-xl"
            style={{ visibility: 'hidden' }}
          >
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar"
              className="absolute right-2 top-1.5 rounded p-0.5 text-sm leading-none text-zinc-400 hover:text-zinc-700"
            >
              ✕
            </button>
            <p className="pr-5 text-[13px] font-extrabold leading-tight">{popContent.title}</p>
            <p className="text-[11px] text-zinc-500">{popContent.subtitle}</p>
            <span className={`mt-1.5 inline-block rounded-full px-2 py-px text-[10px] font-bold ${popContent.pill}`}>{popContent.status}</span>
            <p className="mt-1.5 text-[11px] leading-snug text-zinc-700">{popContent.text}</p>
            {popContent.href && (
              <a href={popContent.href} className="mt-2 inline-block text-[11px] font-bold text-indigo-600 hover:underline">{popContent.cta} →</a>
            )}
          </div>
        )}
        <button
          ref={(el) => { labelRefs.current.ceo = el }}
          type="button"
          onClick={() => onSelect('ceo', null)}
          className="office-label pointer-events-auto absolute flex -translate-x-1/2 -translate-y-full items-center gap-1 whitespace-nowrap rounded-full border border-amber-500/70 bg-white/95 py-px pl-1.5 pr-2 text-[9px] font-bold leading-tight text-amber-800 shadow-sm data-[sel='1']:ring-2 data-[sel='1']:ring-amber-300"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
          Dirección
        </button>
      </div>
    </div>
  )
}

// Para que Dani se ponga al día y se entere si algo se traba: el registro del canal (/canal), la cuenta
// de correcciones por punto y la detección de un par quieto con algo pendiente. Helpers puros.
import { normalizar } from './controles.ts'
import type { RolCanal } from './canal.ts'

// --- registro ------------------------------------------------------------

export type Entrada = {
  at: number
  rol: RolCanal
  // pedido, siguiente, agregado, correccion, plan, informe, avance…; aprobado; rechazo (lo frenó el mod)
  tipo: string
  paso: string
  resumen: string
  // de una aprobación
  deDani?: string[]
  sinPreguntar?: string[]
}

const MAX_ENTRADAS = 200

export const sumarEntrada = (xs: readonly Entrada[], e: Entrada): Entrada[] => [...xs.slice(-(MAX_ENTRADAS - 1)), e]

/** La primera línea con contenido, corta. */
export function resumir(texto: string, largo = 90): string {
  const linea = texto.split('\n').map(l => l.replace(/[*#`]/g, '').trim()).find(Boolean) ?? ''
  return linea.length > largo ? linea.slice(0, largo - 1).trimEnd() + '…' : linea
}

const ICONO: Record<string, string> = { aprobado: '✓', rechazo: '✗', informe: '■', pregunta: '?', correccion: '↺' }

/** Lo que muestra /canal: una línea por movimiento, y debajo de cada aprobación qué decidió cada uno. */
export function verRegistro(entradas: readonly Entrada[], cuantas: number, hora: (at: number) => string): string {
  const orden = [...entradas].sort((a, b) => a.at - b.at)
  if (!orden.length) return 'Todavía no hay movimientos en el canal de este repo.'
  const lineas = orden.slice(-cuantas).flatMap(e => [
    hora(e.at) + '  ' + (ICONO[e.tipo] ?? '→') + ' ' + (e.rol === 'worker' ? 'worker' : 'orquestador') + ' · ' + e.tipo + ' ' + e.paso + ': ' + e.resumen,
    ...(e.deDani ?? []).map(d => '         vos: ' + d),
    ...(e.sinPreguntar ?? []).map(d => '         ⚠ sin preguntarte: ' + d),
  ])
  if (orden.length > cuantas) lineas.unshift('(' + (orden.length - cuantas) + ' anteriores: /canal todo)')
  return lineas.join('\n')
}

/** Los pasos que quedaron en cola: ni el worker mandó su plan ni volvieron a pedirse. */
export function enCola(entradas: readonly Entrada[]): string[] {
  const cola = new Set<string>()
  for (const e of [...entradas].sort((a, b) => a.at - b.at)) {
    if (e.tipo === 'siguiente') cola.add(e.paso)
    else if (e.tipo === 'plan' || e.tipo === 'pedido') cola.delete(e.paso)
  }
  return [...cola]
}

// --- correcciones --------------------------------------------------------

export const MAX_CORRECCIONES = 3
export type Punto = { nombre: string; veces: number; frenado?: true }

/**
 * Suma una corrección a cada punto. Si alguno ya tuvo tres, no se manda: ese punto queda frenado hasta que
 * Dani escriba algo.
 */
export function sumarCorreccion(puntos: readonly Punto[], nuevos: readonly string[]): { ok: boolean; puntos: Punto[]; agotados: string[] } {
  const clave = (p: string) => normalizar(p)
  const lista = [...new Map(nuevos.map(n => [clave(n), n.trim()])).values()]
  const agotados = lista.filter(n => puntos.some(p => clave(p.nombre) === clave(n) && p.veces >= MAX_CORRECCIONES))
  if (agotados.length) {
    return { ok: false, agotados, puntos: puntos.map(p => (agotados.some(a => clave(a) === clave(p.nombre)) ? { ...p, frenado: true as const } : p)) }
  }
  const salida = puntos.map(p => (lista.some(n => clave(n) === clave(p.nombre)) ? { ...p, veces: p.veces + 1 } : p))
  for (const n of lista) if (!puntos.some(p => clave(p.nombre) === clave(n))) salida.push({ nombre: n, veces: 1 })
  return { ok: true, agotados: [], puntos: salida }
}

/** Habló Dani: los puntos frenados vuelven a cero. */
export const soltarFrenados = (puntos: readonly Punto[]): Punto[] => puntos.filter(p => !p.frenado)

export const verPuntos = (puntos: readonly Punto[]): string => puntos.map(p => '«' + p.nombre + '» ' + p.veces + ' de ' + MAX_CORRECCIONES).join(', ')

// --- trabados ------------------------------------------------------------

export type Viva = { sessionId: string; status?: string; statusUpdatedAt?: number }

export const QUIETO_MS = 5 * 60_000
export const PERMISO_MS = 60_000

/**
 * Qué está trabado, o undefined. Si lo último lo mandó el worker y el orquestador ya tuvo su turno, está
 * esperando a Dani: eso no es una traba.
 */
export function trabado(ultima: Entrada | undefined, orq: Viva | undefined, wrk: Viva | undefined, ahora: number): string | undefined {
  if (!ultima || !orq) return undefined
  const hace = (v: Viva) => ahora - (v.statusUpdatedAt ?? ahora)
  if (wrk?.status === 'waiting' && hace(wrk) >= PERMISO_MS) return 'el worker está esperando algo tuyo en su terminal (un permiso o una pregunta)'
  const pendiente = ultima.rol === 'orquestador' && ['pedido', 'siguiente', 'agregado', 'correccion', 'respuesta', 'aprobado'].includes(ultima.tipo)
  // Un avance dice que sigue trabajando: si después se queda quieto, algo pasó
  const avisado = ultima.rol === 'worker' && ultima.tipo === 'avance'
  if ((pendiente || avisado) && !wrk) return ahora - ultima.at >= PERMISO_MS ? 'el worker se cerró o perdió el rol con ' + ultima.paso + ' pendiente' : undefined
  if (orq.status !== 'idle') return undefined
  if (pendiente && wrk?.status === 'idle' && hace(wrk) >= QUIETO_MS) return 'el worker está quieto y no contestó: ' + ultima.tipo + ' ' + ultima.paso + ' (puede tener algo en segundo plano)'
  if (avisado && wrk?.status === 'idle' && hace(wrk) >= QUIETO_MS) return 'el worker avisó un avance de ' + ultima.paso + ' y se quedó quieto (puede tener algo en segundo plano)'
  if (ultima.rol === 'worker' && hace(orq) >= QUIETO_MS && (orq.statusUpdatedAt ?? 0) < ultima.at) return 'el orquestador no tomó lo último del worker: ' + ultima.tipo + ' ' + ultima.paso
  return undefined
}

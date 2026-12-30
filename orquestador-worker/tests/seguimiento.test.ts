import { expect, test } from 'claude-code/testing'
import { enCola, resumir, trabado, verRegistro } from '../hooks/seguimiento.ts'
import type { Entrada, Viva } from '../hooks/seguimiento.ts'

const MIN = 60_000
const T = 100 * MIN
const e = (rol: Entrada['rol'], tipo: string, at = T - 20 * MIN): Entrada => ({ at, rol, tipo, paso: 'F1', resumen: 'x' })
const v = (status: string, hace: number): Viva => ({ sessionId: 's', status, statusUpdatedAt: T - hace })

test('trabado: avisa si hay algo pendiente y nadie trabaja', () => {
  expect(trabado(e('orquestador', 'pedido'), v('idle', 9 * MIN), v('idle', 6 * MIN), T)).toMatch(/worker está quieto.*pedido F1/)
  expect(trabado(e('orquestador', 'aprobado'), v('busy', 9 * MIN), v('waiting', 2 * MIN), T)).toMatch(/esperando algo tuyo/)
  expect(trabado(e('orquestador', 'pedido'), v('idle', 9 * MIN), undefined, T)).toMatch(/se cerró o perdió el rol/)
  expect(trabado(e('worker', 'plan', T - 8 * MIN), v('idle', 20 * MIN), v('idle', 8 * MIN), T)).toMatch(/orquestador no tomó/)
})

test('trabado: no molesta si trabajan, si espera a Dani o si ya terminó', () => {
  expect(trabado(undefined, v('idle', 99 * MIN), v('idle', 99 * MIN), T)).toBe(undefined)
  expect(trabado(e('orquestador', 'pedido'), v('idle', 9 * MIN), v('busy', 30 * MIN), T)).toBe(undefined)
  expect(trabado(e('orquestador', 'pedido'), v('idle', 9 * MIN), v('idle', 2 * MIN), T)).toBe(undefined)
  // el orquestador ya leyó el plan o el informe y terminó su turno: le toca a Dani
  expect(trabado(e('worker', 'plan'), v('idle', 10 * MIN), v('idle', 19 * MIN), T)).toBe(undefined)
  expect(trabado(e('worker', 'informe'), v('idle', 10 * MIN), undefined, T)).toBe(undefined)
})

test('avance y cola', () => {
  // un avance no es una espera, salvo que después se quede quieto o se cierre
  expect(trabado(e('worker', 'avance'), v('idle', 10 * MIN), v('busy', 19 * MIN), T)).toBe(undefined)
  expect(trabado(e('worker', 'avance'), v('idle', 10 * MIN), v('idle', 6 * MIN), T)).toMatch(/avisó un avance de F1 y se quedó quieto/)
  expect(trabado(e('worker', 'avance'), v('idle', 10 * MIN), undefined, T)).toMatch(/se cerró/)
  const p = (tipo: string, paso: string, at: number): Entrada => ({ at, rol: 'orquestador', tipo, paso, resumen: 'x' })
  expect(enCola([p('siguiente', 'F2', 1), p('siguiente', 'F3', 2), p('informe', 'F2', 3)])).toEqual(['F2', 'F3'])
  expect(enCola([p('plan', 'F2', 5), p('siguiente', 'F2', 1), p('siguiente', 'F3', 2), p('pedido', 'F3', 6)])).toEqual([])
})

test('verRegistro: recorta y dice cuántas quedaron afuera', () => {
  const r = verRegistro([e('worker', 'plan', 2), e('orquestador', 'pedido', 1)], 1, String)
  expect(r).toBe('(1 anteriores: /canal todo)\n2  → worker · plan F1: x')
  expect(verRegistro([], 5, String)).toMatch(/Todavía no hay/)
  expect(resumir('\n## **Hola** mundo\notra')).toBe('Hola mundo')
})

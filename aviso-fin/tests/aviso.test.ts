import { expect, mock, test } from 'claude-code/testing'
import { primeraLinea } from '../hooks/register'

const ok = { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
const fin = { answer: '## Listo\nresto', durationMs: 5000, isAborted: false, turnId: 't1', reason: 'answer' } as const

test('primeraLinea saca markdown y recorta', () => {
  expect(primeraLinea('\n\n**Listo**, el mod quedó.\nmás')).toBe('Listo, el mod quedó.')
  expect(primeraLinea('x'.repeat(200), 10)).toBe(`${'x'.repeat(9)}…`)
  expect(primeraLinea(undefined)).toBe('')
})

test('al terminar el turno principal suena y notifica', async ($, on) => {
  const corridas: string[][] = []
  on('session.cwd', () => ({ value: '/home/dani-h/work/control_devo' }))
  on('turn.complete', e => ({ text: 'x' }))
  on('agent.list', () => ({ value: [] }))
  on('process.run', (_$, e) => (corridas.push([...e.argv]), ok))
  await $.turn.complete(fin)
  expect(corridas.map(a => a[0])).toEqual(['git', 'paplay', 'notify-send'])
  expect(corridas[2]).toContain('Claude terminó · control_devo')
  expect(corridas[2]).toContain('Listo')
})

test('dentro de un repo la notificación dice el nombre del repo', async ($, on) => {
  const corridas: string[][] = []
  on('session.cwd', () => ({ value: '/home/dani-h/work/control_devo/app/sub' }))
  on('turn.complete', () => ({ text: 'x' }))
  on('agent.list', () => ({ value: [] }))
  on('process.run', (_$, e) => {
    corridas.push([...e.argv])
    return e.argv.includes('--show-toplevel') ? { value: { ...ok.value, stdout: '/home/dani-h/work/control_devo\n' } } : ok
  })
  await $.turn.complete(fin)
  expect(corridas.at(-1)).toContain('Claude terminó · control_devo')
})

test('fuera de un repo la notificación dice la tarea, recortada', async ($, on) => {
  const corridas: string[][] = []
  on('session.cwd', () => ({ value: '/home/dani-h/work' }))
  on('session.messages', () => ({ value: [{ role: 'user', text: 'como apago el bloqueo del mod malvado este que evita los commits?', toolUses: [] }] }) as never)
  on('turn.complete', () => ({ text: 'x' }))
  on('agent.list', () => ({ value: [] }))
  on('process.run', (_$, e) => (corridas.push([...e.argv]), e.argv[0] === 'git' ? { value: { ...ok.value, exitCode: 128 } } : ok))
  await $.turn.complete(fin)
  const titulo = corridas.at(-1)?.find(a => a.startsWith('Claude terminó')) ?? ''
  expect(titulo).toBe('Claude terminó · como apago el bloqueo del mod malvado e…')
})

test('el turno de un subagente no avisa', async ($, on) => {
  const corridas: string[][] = []
  on('session.cwd', () => ({ value: '/x' }))
  on('turn.complete', () => ({ text: 'x' }))
  on('agent.list', () => ({ value: [] }))
  on('process.run', (_$, e) => (corridas.push([...e.argv]), ok))
  await $.turn.complete({ ...fin, agentId: 'a1' })
  expect(corridas).toEqual([])
})

test('con agentes laburando no avisa', async ($, on) => {
  const corridas: string[][] = []
  on('session.cwd', () => ({ value: '/x' }))
  on('turn.complete', () => ({ text: 'x' }))
  on('agent.list', () => ({ value: [{ id: 'a1', description: 'buscar', type: 'Explore', status: 'running' }] as never }))
  on('process.run', (_$, e) => (corridas.push([...e.argv]), ok))
  await $.turn.complete(fin)
  expect(corridas).toEqual([])
})

test('un permiso trabado avisa "te necesita" recién a los 6 s', async ($, on) => {
  const reloj = mock.clock(on)
  const corridas: string[][] = []
  on('session.cwd', () => ({ value: '/x/proyecto' }))
  on('tool.check', () => ({ decision: 'ask' }))
  on('agent.list', () => ({ value: [] }))
  on('process.run', (_$, e) => (corridas.push([...e.argv]), ok))
  await $.tool.check({ tool: 'Bash', input: { command: 'rm -rf x' } })
  await reloj.advance(6000)
  expect(corridas).toEqual([]) // una consulta (sin tool_use_id) no es un diálogo real
  await $.tool.check({ tool: 'Bash', input: { command: 'rm -rf x' }, tool_use_id: 'tu1' } as never)
  await reloj.advance(5000)
  expect(corridas).toEqual([])
  await reloj.advance(1000)
  expect(corridas.at(-1)).toContain('Claude te necesita · proyecto')
})

test('modo auto/plan: el ask que el clasificador aprueba y corre no avisa', async ($, on) => {
  const reloj = mock.clock(on)
  const corridas: string[][] = []
  let id = ''
  on('session.cwd', () => ({ value: '/x' }))
  on('tool.check', () => ({ decision: 'ask' }))
  on('tool.call', (_$, e) => ((id = e.tool_use_id), { result: { text: 'ok' } }) as never)
  on('agent.list', () => ({ value: [] }))
  on('process.run', (_$, e) => (corridas.push([...e.argv]), ok))
  await $.tool.call({ tool: 'Read', file_path: '/x/a.md' })
  await $.tool.check({ tool: 'Read', input: { file_path: '/x/a.md' }, tool_use_id: id } as never)
  await reloj.advance(10000)
  expect(corridas).toEqual([])
})

test('modo plan: el ask aprobado cuya herramienta tarda más de 6 s no avisa', async ($, on) => {
  const reloj = mock.clock(on)
  const corridas: string[][] = []
  let terminar = () => {}
  on('session.cwd', () => ({ value: '/x' }))
  on('tool.check', () => ({ decision: 'ask' }))
  on('tool.call', () => new Promise(res => (terminar = () => res({ result: { text: 'ok' } }))) as never)
  on('agent.list', () => ({ value: [] }))
  on('process.run', (_$, e) => (corridas.push([...e.argv]), ok))
  await $.tool.check({ tool: 'Bash', input: { command: 'gh api user' }, tool_use_id: 'tu3' } as never)
  const llamada = $.tool.call({ tool: 'Bash', command: 'gh api user', tool_use_id: 'tu3' } as never)
  await reloj.advance(10000)
  expect(corridas).toEqual([])
  terminar()
  await llamada
})

test('un ask dentro de un subagente no avisa', async ($, on) => {
  const reloj = mock.clock(on)
  const corridas: string[][] = []
  on('session.cwd', () => ({ value: '/x' }))
  on('tool.check', () => ({ decision: 'ask' }))
  on('agent.list', () => ({ value: [] }))
  on('process.run', (_$, e) => (corridas.push([...e.argv]), ok))
  await $.tool.check({ tool: 'Bash', input: { command: 'ls' }, tool_use_id: 'tu2', agentId: 'a1' } as never)
  await reloj.advance(10000)
  expect(corridas).toEqual([])
})

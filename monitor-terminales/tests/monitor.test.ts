import { expect, test } from 'claude-code/testing'
import { primeraLinea } from '../hooks/register'

const run = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
const ENV: Record<string, string> = { HOME: '/home/x', WINDOWID: '83886085', XDG_CURRENT_DESKTOP: 'X-Cinnamon' }
const ARCHIVO = '/home/x/.claude/state/monitor-terminales/4242.json'

// Engancha los nouns que usa el mod y devuelve lo escrito, lo borrado y los comandos
function entorno(on: any) {
  const escrito: Record<string, string> = {}
  const borrado: string[] = []
  const comandos: string[][] = []
  on('env.get', (_$: unknown, e: { name: string }) => ({ value: ENV[e.name] }))
  on('session.id', () => ({ value: 'ses-1' }))
  on('session.messages', () => ({ value: [] }))
  on('session.start', (_$: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.state', (_$: unknown, e: { status: string }) => ({ status: e.status }))
  on('session.end', () => ({ sessionId: 'ses-1' }))
  on('fs.write', (_$: unknown, e: { path: string; text: string }) => ((escrito[e.path] = e.text), { value: undefined }))
  on('fs.remove', (_$: unknown, e: { path: string }) => (borrado.push(e.path), { value: undefined }))
  on('process.run', (_$: unknown, e: { argv: string[] }) => {
    comandos.push([...e.argv])
    if (e.argv[0] === 'sh' && e.argv[1] === '-c') return run('4242\n')
    if (e.argv[0] === 'git') return run('/home/x/work/mi-repo\n')
    return run('')
  })
  const leer = () => JSON.parse(escrito[ARCHIVO]!)
  return { escrito, borrado, comandos, leer }
}

const inicio = { cwd: '/home/x/work/mi-repo/sub', surface: 'terminal', isInteractive: true } as const

test('primeraLinea saca markdown y recorta', () => {
  expect(primeraLinea('\n**Hola** mundo\nresto')).toBe('Hola mundo')
  expect(primeraLinea('x'.repeat(80), 10)).toBe(`${'x'.repeat(9)}…`)
})

test('al iniciar publica pid, ventana y repo, e instala el applet', async ($, on) => {
  const t = entorno(on)
  await $.session.start(inicio)
  await new Promise(r => setTimeout(r, 0))
  const s = t.leer()
  expect(s.pid).toBe(4242)
  expect(s.windowId).toBe('83886085')
  expect(s.lugar).toBe('mi-repo')
  expect(s.status).toBe('idle')
  expect(s.nueva).toBe(true)
  expect(t.comandos.some(a => a[0] === 'sh' && String(a[1]).endsWith('/applet/instalar.sh'))).toBe(true)
})

test('session.state: busy saca lo de nueva, waiting guarda en qué espera', async ($, on) => {
  const t = entorno(on)
  await $.session.start(inicio)
  await $.session.state({ status: 'busy' })
  await new Promise(r => setTimeout(r, 0))
  expect(t.leer().nueva).toBe(false)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await new Promise(r => setTimeout(r, 0))
  expect(t.leer().status).toBe('waiting')
  expect(t.leer().waitingFor).toBe('permission prompt')
})

test('AskUserQuestion marca pregunta y se limpia al volver a trabajar', async ($, on) => {
  const t = entorno(on)
  on('tool.check', () => ({ decision: 'ask' }))
  await $.session.start(inicio)
  await $.session.state({ status: 'busy' })
  await $.tool.check({ tool: 'AskUserQuestion', input: { questions: [] } } as never)
  await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
  await new Promise(r => setTimeout(r, 0))
  expect(t.leer().motivo).toBe('pregunta')
  await $.session.state({ status: 'busy' })
  await new Promise(r => setTimeout(r, 0))
  expect(t.leer().motivo).toBe(null)
})

test('session.end borra el archivo, salvo /clear que lo deja como nueva', async ($, on) => {
  const t = entorno(on)
  await $.session.start(inicio)
  await $.session.state({ status: 'busy' })
  await $.session.end({ reason: 'clear', sessionId: 'ses-1', resume: { id: 'ses-1' } } as never)
  await new Promise(r => setTimeout(r, 0))
  expect(t.leer().nueva).toBe(true)
  expect(t.borrado).toEqual([])
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'ses-1', resume: { id: 'ses-1' } } as never)
  expect(t.borrado).toEqual([ARCHIVO])
})

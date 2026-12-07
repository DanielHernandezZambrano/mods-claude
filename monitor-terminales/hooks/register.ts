import type { EngineInterface, Register } from 'claude-code'

// Publica qué está haciendo esta sesión en ~/.claude/state/monitor-terminales/<pid>.json para el
// applet del panel de Cinnamon (applet/monitor-claude@dani), que lista las terminales, cuenta las
// paradas y lleva a la ventana al clickear. La clave es el pid de claude: /clear cambia el session id
// sin un session.start nuevo.
//
// El estado sale del evento session.state del engine: `busy` (turno o subagentes de fondo),
// `waiting` (+ waitingFor) o `idle`. Las shells de fondo dejan la sesión en `idle`: eso lo resuelve
// el applet mirando los hijos del proceso.

export type Motivo = 'pregunta' | 'plan' | null

export type Estado = {
  pid: number
  sessionId: string
  cwd: string
  lugar: string
  windowId: string
  status: 'busy' | 'waiting' | 'idle'
  waitingFor: string | null
  motivo: Motivo
  nueva: boolean // todavía no corrió ningún turno: no cuenta como parada
  error: boolean // el último turno se cortó por error o rechazo
  desde: number // ms del último cambio de status
}

let estado: Estado | null = null
let path = ''
let cola: Promise<unknown> = Promise.resolve()

export function primeraLinea(texto: string | undefined, max = 60): string {
  const linea = (texto ?? '').split('\n').map(l => l.replace(/[*_`#>]/g, '').trim()).find(l => l) ?? ''
  return linea.length > max ? `${linea.slice(0, max - 1)}…` : linea
}

function carpeta(cwd: string): string {
  return cwd.split('/').filter(Boolean).pop() ?? cwd
}

async function sh($: EngineInterface, argv: string[], cwd?: string): Promise<string> {
  try {
    const r = await $.process.run(argv, { cwd, timeoutMs: 3000 })
    return r.exitCode === 0 ? r.stdout.trim() : ''
  } catch {
    return ''
  }
}

// El repo si el cwd está en uno; si no, la tarea (primer mensaje); si no, la carpeta.
async function lugar($: EngineInterface, cwd: string): Promise<string> {
  const repo = await sh($, ['git', 'rev-parse', '--show-toplevel'], cwd)
  if (repo) return carpeta(repo)
  try {
    const tarea = primeraLinea((await $.session.messages()).find(m => m.role === 'user' && m.text?.trim())?.text, 40)
    if (tarea) return tarea
  } catch {}
  return carpeta(cwd)
}

function guardar($: EngineInterface) {
  if (!estado || !path) return
  const texto = JSON.stringify(estado)
  const destino = path
  cola = cola.then(() => $.fs.write(destino, texto)).catch(() => {})
}

function cambiar($: EngineInterface, cambios: Partial<Estado>) {
  if (!estado) return
  const status = cambios.status ?? estado.status
  const desde = status !== estado.status || cambios.waitingFor !== undefined ? Date.now() : estado.desde
  estado = { ...estado, ...cambios, desde }
  guardar($)
}

async function iniciar($: EngineInterface, cwd: string) {
  const home = (await $.env.get('HOME')) ?? ''
  if (!home) return
  const pid = Number(await sh($, ['sh', '-c', 'echo $PPID'])) || 0
  if (!pid) return
  const dir = home + '/.claude/state/monitor-terminales'
  await sh($, ['mkdir', '-p', dir])
  path = dir + '/' + pid + '.json'
  estado = {
    pid,
    sessionId: await $.session.id(),
    cwd,
    lugar: await lugar($, cwd),
    windowId: (await $.env.get('WINDOWID')) ?? '',
    status: estado?.status ?? 'idle',
    waitingFor: null,
    motivo: null,
    nueva: true,
    error: false,
    desde: Date.now(),
  }
  guardar($)
  // Deja el applet instalado y en el panel (idempotente); solo en Cinnamon
  if (/cinnamon/i.test((await $.env.get('XDG_CURRENT_DESKTOP')) ?? '')) {
    sh($, ['sh', $.plugin.root + '/applet/instalar.sh']).catch(() => {})
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    if (e.isInteractive) await iniciar($, e.cwd)
    return r
  })

  on('session.state', async ($, e, next) => {
    const r = await next(e)
    cambiar($, {
      status: e.status,
      waitingFor: e.waitingFor ?? null,
      ...(e.status === 'busy' ? { nueva: false, error: false } : {}),
      ...(e.status !== 'waiting' ? { motivo: null } : {}),
    })
    return r
  })

  // Pregunta o plan: sus diálogos salen en el chequeo de permiso, así que se marca antes; el waiting
  // que llega después es por esto. Se limpia cuando la sesión deja de esperar.
  on('tool.check', { tool: ['AskUserQuestion', 'ExitPlanMode'] }, async ($, e, next) => {
    cambiar($, { motivo: e.tool === 'AskUserQuestion' ? 'pregunta' : 'plan', nueva: false })
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined && estado) {
      cambiar($, { error: e.reason === 'error' || e.reason === 'refusal', nueva: false, lugar: await lugar($, estado.cwd) })
    }
    return r
  })

  on('session.end', async ($, e, next) => {
    if (estado && path) {
      if (e.reason === 'clear') {
        cambiar($, { nueva: true, error: false, motivo: null, lugar: carpeta(estado.cwd) })
      } else {
        const p = path
        estado = null
        await cola
        await $.fs.remove(p).catch(() => {})
      }
    }
    return next(e)
  })
}

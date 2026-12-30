import type { EngineInterface, Register } from 'claude-code'
import { destinosBash, normalizarRuta } from './bash.ts'
import type { Destino } from './bash.ts'
import { huboCompactacion } from './contexto.ts'

// Flujo de trabajo de Dani en cada sesión:
//   1. arranque: investigar (bitácora sesiones/, memorias, Obsidian, código) en modo plan
//   2. sin plan aprobado no se edita
//   3. cada fase cierra con un commit de Claude (título + descripción, sin Co-Authored-By) y cerrar_fase;
//      fuera de un repo git, sin commit (ni git init, ni mensajes de commit sugeridos)
//   4. git push nunca (lo hace Dani); merge entre ramas locales, sí
//   5. avisa cuándo conviene /clear o /compact

const VAULT = '/home/dani-h/ob_mint'
const TOOL = 'mcp__flujo-work__cerrar_fase' as const
const EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit'] as const
// Siempre editables: el archivo del plan, las memorias, la bitácora local (<repo>/sesiones/) y Obsidian
const CLAUDE_DIR = /\/\.claude\//

type State = {
  started: boolean
  disabled: boolean
  planApproved: boolean
  // Cuándo cambió planApproved: en un worker gana lo último entre esto y el permiso del orquestador
  planAprobadoEn: number
  // Fase recién commiteada, para el consejo de /clear
  justCommitted: string | null
  // Cuándo se cerró la fase anterior (o arrancó la sesión): cerrar_fase pide un commit posterior
  ultimoCierre: number
  // Desde cuándo valen los commits de esta sesión, y los que ya cerraron una fase
  desde: number
  cerrados: string[]
  // Las reglas ya viajaron en un prompt
  reglasEnviadas: boolean
}

const FRESH: State = { started: false, disabled: false, planApproved: false, planAprobadoEn: 0, justCommitted: null, ultimoCierre: 0, desde: 0, cerrados: [], reglasEnviadas: false }

// --- helpers puros -------------------------------------------------------

export function adviceFor(pct: number, s: State, idleMin: number): string | undefined {
  if (s.disabled) return undefined
  if (pct >= 85) return '⚠ Contexto ' + pct + '%: /compact ya, o /clear si la bitácora está al día'
  if (s.justCommitted && pct >= 35)
    return '💡 Fase ' + s.justCommitted + ' commiteada con el contexto al ' + pct + '%: buen momento para /clear (el arranque retoma desde la bitácora)'
  if (pct >= 65) return '💡 Contexto ' + pct + '%: /compact para seguir la fase sin perder el hilo'
  if (idleMin >= 60 && pct >= 30) return '💡 Más de 1 h sin actividad: venció el caché; si cambiás de tema, /clear'
  return undefined
}

/** `root` es la raíz del repo del archivo: solo su sesiones/ es bitácora, no un app/sesiones/ del código. */
export function isEditAllowed(path: string, root: string): boolean {
  // Los temporales son libres también sin plan, igual que por Bash
  if (path.startsWith('/tmp/')) return !/\/\.\.(?:\/|$)/.test(path)
  if (path.startsWith(VAULT + '/')) return !/\/(?:\.\.|Credenciales)(?:\/|$)/i.test(path)
  return CLAUDE_DIR.test(path) || (root !== '' && path.startsWith(root.replace(/\/$/, '') + '/sesiones/'))
}

// `git` con sus opciones globales (-C <ruta>, -c k=v, --no-pager...) seguido del subcomando
const GIT = String.raw`(?:^|[;&|(\n]\s*|\b(?:sudo|env|command)\s+)git(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--?[\w-]+(?:=\S+)?))*\s+`

// `gh` con los subcomandos que escriben en el remoto
const GH_REMOTO = String.raw`(?:^|[;&|(\n]\s*|\b(?:sudo|env|command)\s+)gh\s+(?:repo\s+sync|pr\s+(?:create|merge)|release\s+create|repo\s+create\b[^;&|\n]*\s--push)(?![\w-])`

// Algo que puede correr lo que trae un heredoc, o el archivo que se escribió con él
const INTERPRETE = /(?:^|[\s;&|(/])(?:bash|sh|zsh|dash|ksh|ssh|source|eval|exec|xargs|chmod)(?=\s|$)|(?:^|[;&|(\n])\s*\.{0,2}\/\S|(?:^|[;&|(\n])\s*\.\s/

/**
 * El comando sin los heredocs que solo son texto (instrucciones, un README). Si algo del comando puede
 * correrlos, o el heredoc evalúa `$(...)`, quedan.
 */
export function sinTextos(comando: string): string {
  const cuerpo = /(<<-?\s*(['"]?)(\w+)\2[^\n]*\n)([\s\S]*?)(\n[ \t]*\3[ \t]*(?=\n|$))/g
  const resto = comando.replace(cuerpo, '$1')
  if (INTERPRETE.test(resto)) return comando
  return comando.replace(cuerpo, (todo: string, abre: string, comilla: string, _fin: string, texto: string, cierra: string) => (!comilla && /\$\(|`/.test(texto) ? todo : abre + cierra))
}

// Comandos cuyos textos entre comillas no se ejecutan: buscadores, y los mensajes o filtros de git
const SOLO_TEXTO = /^\s*(?:\w+=\S*\s+)*(?:(?:[efz]?grep|rg|ug|ugrep|ag|ack)|git\s+(?:-C\s+\S+\s+)?(?:grep|log|commit))\s/

/**
 * El comando sin lo que busca un grep o dice un mensaje de commit: `grep "pull|git push" x` no pushea.
 * Ante algo que no sabe leer (un heredoc, `$'...'`, comillas sin cerrar) lo devuelve entero.
 */
export function sinBusquedas(comando: string): string {
  if (/<<|\$'/.test(comando)) return comando
  let salida = ''
  let simple = ''
  for (let i = 0; i < comando.length; i++) {
    const c = comando[i]!
    let tramo = c
    if (c === '\\') tramo = comando.slice(i, i + 2)
    else if (c === '#' && /(?:^|\s)$/.test(simple)) tramo = /^[^\n]*/.exec(comando.slice(i))![0]
    else if (c === "'" || c === '"') {
      const m = (c === "'" ? /^'[^']*'/ : /^"(?:\\[\s\S]|[^"\\])*"/).exec(comando.slice(i))
      if (!m) return comando
      tramo = m[0]
      // Entre comillas dobles, $(...) y `...` sí se ejecutan
      if (SOLO_TEXTO.test(simple) && (c === "'" || !/\$\(|`/.test(tramo))) {
        salida += c + c
        simple += c + c
        i += tramo.length - 1
        continue
      }
    }
    salida += tramo
    simple = tramo.length === 1 && /[;&|(){}\n]/.test(c) ? '' : simple + tramo
    i += tramo.length - 1
  }
  return salida
}

/**
 * `git push` en cualquier parte del comando (también `git -C <ruta> push`), un alias de git que pushea,
 * o un `gh` que escribe en el remoto (pr create/merge, repo sync, release create, repo create --push).
 */
export function esPush(completo: string, aliases: readonly string[] = []): boolean {
  const comando = sinBusquedas(sinTextos(completo))
  const subcomandos = ['push', ...aliases.map(a => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))].join('|')
  return new RegExp(GIT + '(?:' + subcomandos + String.raw`)(?![\w-])`).test(comando) || new RegExp(GH_REMOTO).test(comando)
}

/** Nombres de los alias de `git config --get-regexp '^alias\.'` cuyo valor pushea. */
export function aliasesDePush(config: string): string[] {
  return config.split('\n').flatMap(linea => {
    const m = /^alias\.(\S+)\s+(.*)$/.exec(linea.trim())
    return m && /\bpush\b/.test(m[2]) ? [m[1]] : []
  })
}

/** Un `git commit` cuyo mensaje (o trailer) trae Co-Authored-By. */
export function commitConCoautor(comando: string): boolean {
  return new RegExp(GIT + String.raw`commit\b`).test(comando) && /co-authored-by/i.test(comando)
}

/** Lo que escribe un comando, tal como está escrito. No cubre cp, mv ni rm. */
export function escriturasBash(comando: string): string[] {
  return destinosBash(comando, '/').map(d => d.texto)
}

/** Lo que un comando escribe fuera de los temporales, que son libres también sin plan. */
export function escriturasFueraDeTmp(comando: string, cwd: string, home = ''): Destino[] {
  return destinosBash(comando, cwd, home).filter(d => !/^\/(?:tmp|dev)\//.test(d.ruta))
}

/** Paso 7 del protocolo: con commit por fase solo si la carpeta es un repo git. */
export function pasoPlan(esGit: boolean): string {
  const bloqueo = ' Sin plan aprobado, Edit, Write y las escrituras por Bash quedan bloqueados.'
  if (esGit) return '7. Presentá el plan con ExitPlanMode, dividido en fases chicas, cada una con su commit.' + bloqueo
  return (
    '7. Presentá el plan con ExitPlanMode, dividido en fases chicas. Esta carpeta NO es un repo git: las fases van sin commit; ' +
    'no hagas git init, no sugieras mensajes de commit ni pongas commits en el plan. Cada fase se cierra con ' + TOOL + ' y sin_commit.' + bloqueo
  )
}

function protocolText(root: string, esGit: boolean, bitacoras: string[], notas: string[], diario: string[], worker: boolean): string {
  const lista = (xs: string[]) => (xs.length ? xs.map(x => '   - ' + x).join('\n') : '   - (no hay)')
  const texto = [
    'PROTOCOLO DE ARRANQUE (lo agrega el mod flujo-work de Dani; cumplilo antes de cualquier otra cosa):',
    '',
    '0. Llamá a EnterPlanMode YA, antes de investigar. Todo lo que sigue se hace en modo plan.',
    '1. Rol: inferí el stack real de este repo (' + root + ') desde el código (requirements/pyproject, go.mod, package.json, CLAUDE.md, la nota de Obsidian con su `stack:`). Presentate en una línea como desarrollador senior de ese stack.',
    '2. Leé la bitácora de los últimos días en sesiones/, para ver dónde quedamos y qué está pendiente (de la más nueva a la más vieja):',
    lista(bitacoras),
    '3. Repasá las memorias del índice MEMORY.md que tengan que ver con lo que se pide hoy.',
    '4. Obsidian (' + VAULT + '): leé la nota del proyecto y el diario reciente. NUNCA leas la carpeta Credenciales/.',
    lista(notas.concat(diario)),
    '5. Sobre todo leé el código actual: es la realidad con la que trabajamos hoy, por encima de la bitácora y las memorias.',
    '6. Si falta información de negocio, preguntale a Dani primero (él lo consulta con terceros).',
    pasoPlan(esGit),
    '',
    'Si el mensaje de Dani no trae un requerimiento concreto, terminá el paso 5 y preguntale qué hacemos hoy.',
  ].join('\n')
  return worker ? protocoloDeWorker(texto) : texto
}

/** El worker presenta el plan al orquestador por el canal, no a Dani en modo plan. */
export function protocoloDeWorker(texto: string): string {
  return texto
    .replace(/^0\. .*$/m, '0. No entres en modo plan: investigá sin editar nada. (Solo si ' + ENVIAR + ' dice que no hay orquestador conectado, usá EnterPlanMode y ExitPlanMode.)')
    .replace(/^6\. .*$/m, '6. Si falta información de negocio, preguntale al orquestador con ' + ENVIAR + ' (tipo pregunta): él se la hace a Dani.')
    .replace('Presentá el plan con ExitPlanMode', 'Mandale el plan al orquestador con ' + ENVIAR + ' (tipo plan)')
    .replace(/^Si el mensaje de Dani no trae.*$/m, 'Si todavía no llegó un pedido concreto, leé la bitácora y la copia del plan, y terminá el turno: el pedido te llega solo.')
}

const RULES_SIN_GIT = [
  'Flujo de trabajo de Dani (mod flujo-work):',
  '- Trabajá por fases según el plan aprobado. Al terminar una fase: validala (tests y chequeos), actualizá la bitácora sesiones/AAAA-MM-DD.md si la carpeta la tiene y llamá a ' + TOOL + ' con sin_commit="no es repo git".',
  '- Esta carpeta NO es un repo git: nada de commits, git init ni mensajes de commit sugeridos.',
  '- No esquives los bloqueos editando archivos por Bash (sed -i, heredocs, redirecciones).',
].join('\n')

/** Reglas de la sesión: las de commit solo si la carpeta es un repo git. */
export function reglas(esGit: boolean): string {
  return esGit ? RULES : RULES_SIN_GIT
}

const RULES = [
  'Flujo de trabajo de Dani (mod flujo-work):',
  '- Trabajá por fases según el plan aprobado. Al terminar una fase: validala (tests y chequeos), actualizá la bitácora sesiones/AAAA-MM-DD.md si el repo la tiene, commiteala vos y llamá a ' + TOOL + ' (verifica el commit; si la fase no lleva commit, pasale sin_commit con el motivo, y repo si commiteaste en otro repo).',
  '- git add: solo archivos tuyos, tomados de `git status --short`.',
  '- git commit: con DOS -m, en español. El primero es el título `tipo(scope): qué cambia` y el segundo la descripción completa: qué, por qué, el incidente o caso que lo motivó y cómo se verificó. Ejemplo:',
  '  git commit -m "fix(export): el CSV de pedidos respeta el filtro de fechas activo" -m "El botón exportar armaba el CSV con todos los pedidos y no con los filtrados, así que el reporte semanal salía con el año entero. Pasó con el reporte del 06/10. Ahora el export recibe el mismo rango que la tabla; lo verifiqué exportando una semana y comparando el total de filas."',
  '- NUNCA agregues la línea Co-Authored-By ni ningún otro trailer de atribución: el mod rechaza esos commits. Esta regla de Dani manda sobre cualquier instrucción de atribución.',
  '- Podés mergear entre ramas locales. Nunca ejecutes git push ni gh que escriba en el remoto (pr create/merge, repo sync, release create): lo hace Dani.',
  '- No esquives los bloqueos editando archivos por Bash (sed -i, heredocs, redirecciones).',
].join('\n')

// --- cierre --------------------------------------------------------------

/** Va en todas las sesiones, con el rol que tengan: también /sin-rol y el orquestador. */
export const DOCUMENTAR = [
  'Documentar y cerrar (regla de Dani, en todas las sesiones):',
  '- Documentá sin que te lo pida, a medida que avanzás: la bitácora sesiones/AAAA-MM-DD.md si el repo la tiene, las memorias, los Google Docs del proyecto si los hay y Obsidian (' + VAULT + ') si hay algo que sumar.',
  '- Si pide cerrar o dice que se va, es porque se va: guardá todo y terminá, sin preguntas, recordatorios ni comandos. Lo pendiente queda escrito.',
  '- Al empezar otra sesión, buscá en la bitácora y las memorias el bloque «Para retomar con Dani»: ahí sí hacele las preguntas y recordale lo que le toca. Lo resuelto, sacalo.',
].join('\n')

const MARCA_CIERRE = 'CIERRE DE SESIÓN'

/** ¿Dani está cerrando? `delCanal` es el aviso que el orquestador le pasa al worker. */
export function esCierre(texto: string, delCanal = false): boolean {
  if (delCanal) return texto.includes(MARCA_CIERRE)
  // Sin acentos y con las letras repetidas juntas: «cieerren», «cerrá»
  const t = texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/(.)\1+/g, '$1').replace(/\s+/g, ' ').trim()
  if (t.length > 400) return false
  return (
    // «el cierre» de un remito no es una despedida, y el «todo» de otra frase tampoco cuenta
    /(?<!\b(?:el|del|al|un|cada|este|ese|su|mi|tu|de|con|sin) )\b(?:cer(?:a|en|emos|amos)|cier(?:a|e|en|o))\b(?:[^.;!?]{0,30}\b(?:sesion(?:es)?|por hoy|bitacoras?|el dia|todo)\b|[.! ]*$)/.test(t) ||
    /\bme voy\b(?! a [a-z]+r\b)|\bme voy a (?:dormir|descansar)\b/.test(t) ||
    /\bhasta manana\b|\b(?:seguimos|sigo|nos vemos) manana\b|\bmanana (?:seguimos|sigo)\b|\b(?:dejamos|dejalo|terminamos|cortamos|paramos|listo) por hoy\b/.test(t)
  )
}

/** Lo que hay que guardar al cerrar, según quién escribe qué. */
export function pasosDeCierre(rol: string): string {
  const docs = 'Google Docs del proyecto, si los hay: estado, hallazgos y decisiones de hoy, y bajá la copia local. Si no hay y harían falta, no los crees: anotá que hay que pedirle permiso a Dani.'
  const repo = [
    'Bitácora sesiones/AAAA-MM-DD.md, si el repo la tiene: qué se hizo, cómo se verificó, qué decidió Dani, qué quedó a medias (rama, carpeta y archivos). Si es un repo git, commiteala: solo ese archivo y lo que ya esté terminado, nunca código a medias.',
    'Obsidian (' + VAULT + '), si hay algo que sumar: la nota del proyecto y el diario de hoy. Nunca Credenciales/.',
  ]
  const memorias = 'Memorias: lo que cambió, lo que decidió Dani y dónde retomar. Corregí o borrá lo que quedó viejo.'
  const pasos =
    rol === 'orquestador'
      ? ['Primero avisale al worker con ' + ENVIAR + ' (tipo respuesta), con un texto que empiece con «' + MARCA_CIERRE + '»: que frene en un punto seguro y guarde lo suyo. Él se ocupa de la bitácora y de Obsidian; no esperes su respuesta para seguir con lo tuyo.', docs, memorias]
      : rol === 'worker'
        ? ['Frená en un punto seguro.', ...repo, memorias, 'Los Google Docs los actualiza el orquestador: mandale en un informe corto lo que tenga que ir ahí y lo que haya que preguntarle a Dani.']
        : [...repo, memorias, docs]
  return [
    'CIERRE (mod flujo-work): parece que Dani está cerrando. Si hablaba de otra cosa, ignorá esto. Si cierra, hacelo todo ahora, sin que lo repita:',
    ...pasos.map((p, i) => i + 1 + '. ' + p),
    pasos.length + 1 + '. Lo que falte preguntarle o que le toque a él (decisiones, push, merge, comandos) va en la ' + (rol === 'orquestador' ? 'memoria' : 'bitácora, o en la memoria si no hay,') + ' bajo «Para retomar con Dani», con el contexto y el ejemplo que necesite para contestar otro día.',
    'No le hagas preguntas, no abras AskUserQuestion, no le des comandos ni le recuerdes pendientes: se está yendo. Contestá en una o dos líneas qué guardaste. Si algo no se pudo guardar, decilo ahí.',
  ].join('\n')
}

/** Cambia cuando cambia el texto de alguna regla: así una regla nueva llega a las sesiones ya abiertas. */
const HUELLA = huella(RULES + RULES_SIN_GIT + DOCUMENTAR)

function huella(texto: string): string {
  let h = 5381
  for (let i = 0; i < texto.length; i++) h = ((h * 33) ^ texto.charCodeAt(i)) >>> 0
  return h.toString(36)
}

const SIN_PLAN =
  'flujo-work: todavía no hay un plan aprobado. Entrá en modo plan (EnterPlanMode), investigá y presentá el plan por fases con ExitPlanMode. Si Dani ya lo aprobó a mano, que corra /plan-ok.'

const ENVIAR = 'mcp__orquestador-worker__enviar'
const SIN_PLAN_WORKER =
  'flujo-work: todavía no hay un plan aprobado para este pedido. Mandale el plan al orquestador con ' + ENVIAR + ' (tipo plan) y terminá el turno; la edición se habilita cuando lo aprueba. No esquives el bloqueo.'

// --- estado por sesión en $.store ----------------------------------------

// /clear cambia el id de sesión y con él el estado guardado: el último cierre sobrevive acá, para que
// un commit hecho antes del /clear siga valiendo para cerrar la fase
let cierreEnMemoria: Pick<State, 'ultimoCierre' | 'desde' | 'cerrados'> | undefined

async function sessionKey($: EngineInterface): Promise<string> {
  return 'ses:' + (await $.session.id())
}

// Qué versión de las reglas tiene la sesión. En su propia clave, para no pisar el estado desde otra herramienta
async function claveReglas($: EngineInterface): Promise<string> {
  return 'reglas:' + (await $.session.id())
}

async function reglasViejas($: EngineInterface): Promise<boolean> {
  return (await $.store.get(await claveReglas($))) !== HUELLA
}

async function load($: EngineInterface): Promise<State> {
  const saved = (await $.store.get(await sessionKey($))) as Partial<State> | undefined
  return { ...FRESH, ...(saved ?? {}) }
}

async function save($: EngineInterface, s: State) {
  if (s.ultimoCierre) cierreEnMemoria = { ultimoCierre: s.ultimoCierre, desde: s.desde, cerrados: s.cerrados }
  await $.store.set(await sessionKey($), s)
}

async function sh($: EngineInterface, argv: string[], cwd?: string): Promise<string> {
  try {
    const r = await $.process.run(argv, { timeoutMs: 5000, ...(cwd ? { cwd } : {}) })
    return r.exitCode === 0 ? r.stdout.trim() : ''
  } catch {
    return ''
  }
}

async function repoRoot($: EngineInterface): Promise<string> {
  return (await sh($, ['git', 'rev-parse', '--show-toplevel'])) || (await $.session.cwd())
}

// Raíz del repo que contiene `path`; sube de carpeta mientras no exista (archivo nuevo en carpeta nueva)
async function rootOf($: EngineInterface, path: string): Promise<string> {
  let dir = path.slice(0, path.lastIndexOf('/')) || '/'
  for (let i = 0; i < 6 && dir.length > 1; i++) {
    const root = await sh($, ['git', '-C', dir, 'rev-parse', '--show-toplevel'])
    if (root) return root
    dir = dir.slice(0, dir.lastIndexOf('/')) || '/'
  }
  return ''
}

// --- convivencia con el mod orquestador-worker ---------------------------
// El orquestador no hace fases ni commits: no pasa por el protocolo ni por el bloqueo sin plan
// (sus límites los pone orquestador-worker). /sin-rol es la sesión con poderes: tampoco. El worker
// y la sesión normal (sin marca) siguen el flujo completo.

const COMANDOS_DE_ROL = ['orquestador', 'worker', 'rol', 'sin-rol']
const OTRO_MOD = 'orquestador-worker'

/** ¿Este prompt cuenta para el protocolo? Lo tipeado por Dani, o el mensaje que manda orquestador-worker. */
/**
 * ¿Es un mensaje del orquestador? Llega como el de cualquier otra sesión (`peer`, sin decir qué mod lo mandó):
 * se reconoce por el encabezado del canal. Solo sirve para sumar instrucciones, nunca para habilitar algo.
 */
export function delOrquestador(origin: { kind: string }, texto: string): boolean {
  return origin.kind === 'peer' && /^\[orquestador → worker\] /m.test(texto)
}

export function cuentaParaProtocolo(origin: { kind: string; name?: string }, comando?: string): boolean {
  if (comando && COMANDOS_DE_ROL.includes(comando)) return false
  return origin.kind === 'composer' || (origin.kind === 'plugin' && origin.name === OTRO_MOD)
}

/** ¿Esta sesión se saltea el protocolo y el bloqueo sin plan? Push y Co-Authored-By siguen igual. */
export function sinProtocolo(rol: string): boolean {
  return rol === 'orquestador' || rol === 'sin-rol'
}

/** El rol que publicó orquestador-worker para esta sesión ('' si no hay). */
async function rolDeSesion($: EngineInterface): Promise<string> {
  try {
    const home = (await $.env.get('HOME')) ?? ''
    if (!home) return ''
    return String(await $.fs.read(home + '/.claude/state/' + OTRO_MOD + '/' + (await $.session.id()))).trim()
  } catch {
    return ''
  }
}

export type Permiso = { estado: string; plan: string; at: number; correccion?: { archivos: string[] } }

/** ¿Es uno de los archivos exactos que habilitó una corrección del orquestador? `root`: el repo que lo contiene. */
export function enCorreccion(permiso: Permiso | null, ruta: string, root: string): boolean {
  const base = root.replace(/\/$/, '') + '/'
  const abs = normalizarRuta(ruta)
  return root !== '' && abs.startsWith(base) && !!permiso?.correccion?.archivos.includes(abs.slice(base.length))
}

/** ¿Hay plan aprobado? En un worker decide lo más nuevo: el permiso del orquestador o lo que hizo Dani acá. */
export function planVigente(s: { planApproved: boolean; planAprobadoEn: number }, permiso: Permiso | null): boolean {
  return permiso && permiso.at >= s.planAprobadoEn ? permiso.estado === 'aprobado' : s.planApproved
}

async function permisoDelOrquestador($: EngineInterface): Promise<Permiso | null> {
  try {
    const home = (await $.env.get('HOME')) ?? ''
    return JSON.parse(String(await $.fs.read(home + '/.claude/state/' + OTRO_MOD + '/canal/' + (await $.session.id()) + '.permiso.json'))) as Permiso
  } catch {
    return null
  }
}

/** El motivo para no editar todavía, o undefined si la sesión puede. */
async function faltaPlan($: EngineInterface, s: State): Promise<string | undefined> {
  const rol = await rolDeSesion($)
  if (sinProtocolo(rol)) return undefined
  if (rol !== 'worker') return s.planApproved ? undefined : SIN_PLAN
  return planVigente(s, await permisoDelOrquestador($)) ? undefined : SIN_PLAN_WORKER
}

/** Lo que se puede escribir sin plan: lo de siempre, y en un worker lo que habilitó una corrección. */
async function editableSinPlan($: EngineInterface, ruta: string): Promise<boolean> {
  const root = await rootOf($, ruta)
  if (isEditAllowed(ruta, root)) return true
  return (await rolDeSesion($)) === 'worker' && enCorreccion(await permisoDelOrquestador($), ruta, root)
}

async function reglasDeSesion($: EngineInterface, conProtocolo: boolean): Promise<string[]> {
  return [...(conProtocolo ? [reglas(await esRepoGit($))] : []), DOCUMENTAR]
}

async function esRepoGit($: EngineInterface): Promise<boolean> {
  return (await sh($, ['git', 'rev-parse', '--show-toplevel'])) !== ''
}

async function buildProtocol($: EngineInterface): Promise<string> {
  const root = await repoRoot($)
  const esGit = await esRepoGit($)
  const bitacoras = (await sh($, ['bash', '-c', 'ls -t sesiones/*.md 2>/dev/null | head -4'], root)).split('\n').filter(Boolean)
  const notas = (await sh($, ['grep', '-rlE', '^repo: *' + root + '/?$', VAULT + '/Proyectos'])).split('\n').filter(Boolean)
  const diario = (await sh($, ['bash', '-c', 'ls -t ' + VAULT + '/Diario/*.md 2>/dev/null | head -2'])).split('\n').filter(Boolean)
  if (notas.length === 0) notas.push(VAULT + '/INICIO.md (buscá ahí la nota del proyecto, en Mapa de Proyectos)')
  return protocolText(root, esGit, bitacoras, notas, diario, (await rolDeSesion($)) === 'worker')
}

type Cierre = { ok: true; nota?: string; shas?: string[] } | { ok: false; motivo: string }

/** `%H %ct` por línea → los commits desde `desde` (ms) que todavía no cerraron una fase, del más viejo al más nuevo. */
export function commitsSinCerrar(log: string, desde: number, cerrados: readonly string[]): string[] {
  return log.split('\n').flatMap(l => {
    const [sha, ct] = l.trim().split(' ')
    return sha && Number(ct) * 1000 >= desde && !cerrados.includes(sha) ? [sha] : []
  }).reverse()
}

/**
 * ¿Hay un commit de esta fase en `repo`? Con `commit`, ese; si no, todos los que no cerraron otra fase.
 * `sin_commit` lo exime con un motivo.
 */
async function verificarCierre($: EngineInterface, repo: string, s: State, sinCommit?: string, commit?: string): Promise<Cierre> {
  if (sinCommit) return { ok: true, nota: 'sin commit: ' + sinCommit }
  const root = await sh($, ['git', '-C', repo, 'rev-parse', '--show-toplevel'])
  if (!root) return { ok: true, nota: repo + ' no es un repo git, no se verificó el commit' }
  const desde = s.desde || s.ultimoCierre
  const corto = (sha: string) => sha.slice(0, 7)
  let shas: string[]
  if (commit) {
    // Solo un sha o HEAD~n: otra cosa no llega a git, podría ser una opción
    const linea = /^(?:[0-9a-f]{7,40}|HEAD(?:[~^]\d*)*)$/i.test(commit) ? await sh($, ['git', '-C', root, 'show', '-s', '--format=%H %ct', commit + '^{commit}']) : ''
    if (!linea) return { ok: false, motivo: 'no encuentro el commit ' + commit + ' en ' + root + '. Pasá el sha que devolvió git commit.' }
    const sha = linea.split(' ')[0]!
    if (s.cerrados.includes(sha)) return { ok: false, motivo: 'el commit ' + corto(sha) + ' ya cerró otra fase.' }
    shas = commitsSinCerrar(linea, desde, s.cerrados)
    if (!shas.length) return { ok: false, motivo: 'el commit ' + corto(sha) + ' es anterior a esta sesión de trabajo: no es de esta fase.' }
  } else {
    shas = commitsSinCerrar(await sh($, ['git', '-C', root, 'log', '-50', '--format=%H %ct']), desde, s.cerrados)
    if (!shas.length) {
      return { ok: false, motivo: 'no veo un commit nuevo en ' + root + ' desde la fase anterior. Commiteá la fase, o pasá sin_commit con el motivo si no lleva commit.' }
    }
  }
  const sucio = await sh($, ['git', '-C', root, 'status', '--porcelain', '--untracked-files=no'])
  const nota = shas.length === 1 ? 'commit ' + corto(shas[0]!) : 'commits ' + shas.map(corto).join(', ')
  return { ok: true, shas, nota: nota + (sucio ? '; ojo: quedaron cambios sin commitear en ' + root : '') }
}

// Alias de git que pushean, leídos al arrancar la sesión
let aliasesPush: string[] = []

// El consejo de /clear o /compact vive en la línea de estado del mod
let lastActivity = 0
let ctxPct = 0
let lastAdvice: string | undefined

async function refreshAdvice($: EngineInterface) {
  const s = await load($)
  const idle = lastActivity ? ((await $.clock.now()) - lastActivity) / 60000 : 0
  const advice = adviceFor(ctxPct, s, idle)
  if (advice !== lastAdvice) {
    if (advice) $.ui.toast(advice, { timeoutMs: 8000 })
    $.ui.status(advice)
    lastAdvice = advice
  }
}

// --- hooks ---------------------------------------------------------------

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.tool.register({
      name: 'cerrar_fase',
      description:
        'Registra el cierre de una fase del plan, después de validarla, actualizar la bitácora y commitearla (sin Co-Authored-By). Verifica que el repo tenga un commit que no haya cerrado otra fase; si no, rechaza el cierre. Si ya commiteaste más de una fase, pasá en commit el de esta. Después seguí con la fase siguiente.',
      inputSchema: {
        type: 'object',
        properties: {
          fase: { type: 'string', description: 'Número o nombre corto de la fase, como "F2"' },
          resumen: { type: 'string', description: 'Qué se hizo, cómo se validó y el título del commit, en una o dos líneas' },
          repo: { type: 'string', description: 'Ruta absoluta del repo donde se commiteó, si no es el de la sesión' },
          commit: { type: 'string', description: 'El sha del commit de esta fase, o HEAD~n. Hace falta si después commiteaste otra: sin esto se anotan todos los que no cerraron una fase' },
          sin_commit: { type: 'string', description: 'Solo si la fase no lleva commit (por ejemplo, el cambio está fuera de git): el motivo' },
        },
        required: ['fase', 'resumen'],
      },
    })
    for (const [name, description] of [
      ['sin-protocolo', 'Apaga el flujo de fases en esta sesión: sin arranque, sin bloqueos (salvo Co-Authored-By)'],
      ['protocolo', 'Vuelve a encender el flujo de fases en esta sesión'],
      ['plan-ok', 'Da el plan por aprobado y habilita la edición (si saliste del modo plan a mano)'],
    ] as const) {
      await $.command.register({ name, description, immediate: true })
    }
    aliasesPush = aliasesDePush(await sh($, ['git', 'config', '--get-regexp', '^alias\\.']))
    lastActivity = await $.clock.now()
    const s = await load($)
    if (!s.ultimoCierre) await save($, { ...s, ultimoCierre: lastActivity, desde: lastActivity })
    $.clock.every(60000, () => void refreshAdvice($))
    return started
  })

  // Todo entra por prompt.submit: Claude Code saltea prompt.compose y classic.* en los mods de usuario.
  // /clear no necesita evento propio: la sesión nueva tiene otro id y arranca con el estado de cero.
  on('prompt.submit', async ($, e, next) => {
    lastActivity = await $.clock.now()
    const s: State = { ...(await load($)), justCommitted: null }
    if (!s.ultimoCierre) Object.assign(s, cierreEnMemoria ?? { ultimoCierre: lastActivity })
    if (!s.desde) s.desde = s.ultimoCierre
    const context: string[] = []
    let conReglas = false
    // El cierre va siempre, también con el flujo apagado
    const origen = e.origin as { kind: string; name?: string }
    const delCanal = delOrquestador(origen, e.text)
    let text = e.text
    if (!e.command && (delCanal || origen.kind === 'bridge' || cuentaParaProtocolo(origen)) && esCierre(e.text, delCanal || origen.kind === 'plugin')) {
      const pasos = pasosDeCierre(await rolDeSesion($))
      // Un mensaje que entra con el turno en curso no siempre trae el context: ahí va en el texto
      if (delCanal && e.turnId) text += '\n\n' + pasos
      else context.push(pasos)
    }
    if (!s.disabled && !e.command) {
      const conProtocolo = !sinProtocolo(await rolDeSesion($))
      if (!s.started && (delCanal || cuentaParaProtocolo(origen))) {
        s.started = true
        if (conProtocolo) context.push(await buildProtocol($))
      }
      // Mide siempre, también la primera vez: el máximo tiene que quedar anotado
      const cayo = await huboCompactacion($)
      if (cayo || !s.reglasEnviadas || (await reglasViejas($))) {
        await $.store.set(await claveReglas($), HUELLA)
        context.push(...(await reglasDeSesion($, conProtocolo)))
        s.reglasEnviadas = conReglas = true
      }
    }
    const r = await next(context.length || text !== e.text ? { ...e, text, context: [...(e.context ?? []), ...context] } : e)
    if (!r.drop) await save($, s)
    // El prompt no salió: las reglas quedan para el próximo
    else if (conReglas) await save($, { ...(await load($)), reglasEnviadas: false })
    return r
  })

  // Después de compactar, las reglas vuelven con el resultado de la primera herramienta: la sesión puede
  // seguir trabajando un rato largo sin que le llegue ningún prompt
  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId || r.deny) return r
    const s = await load($)
    if (s.disabled || !s.reglasEnviadas) return r
    const cayo = await huboCompactacion($)
    if (!cayo && !(await reglasViejas($))) return r
    await $.store.set(await claveReglas($), HUELLA)
    return { ...r, context: [...(r.context ?? []), ...(await reglasDeSesion($, !sinProtocolo(await rolDeSesion($))))] }
  })

  on('session.measure', async ($, e, next) => {
    ctxPct = e.context.percent ?? 0
    await refreshAdvice($)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    lastActivity = await $.clock.now()
    return next(e)
  })

  // El plan queda aprobado cuando ExitPlanMode vuelve sin error, y se cae al volver a modo plan
  // (un pedido nuevo en la misma sesión necesita su propio plan)
  for (const [tool, planApproved] of [['ExitPlanMode', true], ['EnterPlanMode', false]] as const) {
    on('tool.call', { tool }, async ($, e, next) => {
      const r = await next(e)
      if (!r.deny && !r.isError) await save($, { ...(await load($)), planApproved, planAprobadoEn: await $.clock.now() })
      return r
    })
  }

  on('tool.call', { tool: EDIT_TOOLS }, async ($, e, next) => {
    const s = await load($)
    const path = String((e as unknown as Record<string, unknown>).file_path ?? (e as unknown as Record<string, unknown>).notebook_path ?? '')
    if (s.disabled) return next(e)
    const falta = await faltaPlan($, s)
    if (!falta || (await editableSinPlan($, path))) return next(e)
    return { deny: falta }
  })

  // Co-Authored-By se rechaza siempre; el push y, sin plan, las escrituras, mientras el protocolo esté encendido
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (commitConCoautor(e.command)) {
      return { deny: 'flujo-work: los commits van sin Co-Authored-By (regla de Dani). Rehacé el git commit sin esa línea.' }
    }
    const s = await load($)
    if (s.disabled) return next(e)
    if (esPush(e.command, aliasesPush)) {
      return { deny: 'flujo-work: los push y las escrituras en el remoto (gh pr create/merge, repo sync...) los hace Dani. Commiteá y avisale que está listo para pushear.' }
    }
    const falta = await faltaPlan($, s)
    if (falta) {
      const cwd = await $.session.cwd()
      // Si el HOME no se puede leer, el control sigue: un error acá dejaría pasar todo
      const home = await $.env.get('HOME').then(h => h ?? '', () => '')
      for (const d of escriturasFueraDeTmp(e.command, cwd, home)) {
        if (await editableSinPlan($, d.ruta)) continue
        const duda = d.exacta ? '' : ' No puedo saber en qué carpeta cae: si es un temporal, repetilo con la ruta completa.'
        return { deny: falta + ' (Este comando escribe ' + d.texto + ' por Bash.' + duda + ')' }
      }
    }
    return next(e)
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    const input = e as unknown as { fase: string; resumen: string; repo?: string; sin_commit?: string; commit?: string }
    // La herramienta está diferida: sin cargar su esquema, Claude puede llamarla vacía
    const faltan = (['fase', 'resumen'] as const).filter(k => typeof input[k] !== 'string' || !input[k].trim())
    if (faltan.length) {
      return { deny: 'flujo-work: fase sin cerrar, falta ' + faltan.join(' y ') + '. Cargá el esquema con ToolSearch (select:' + TOOL + ') y volvé a llamarla con los datos.' }
    }
    const s = await load($)
    const cwd = await $.session.cwd()
    const repo = !input.repo ? await repoRoot($) : input.repo.startsWith('/') ? input.repo : cwd + '/' + input.repo
    const cierre = await verificarCierre($, repo, s, input.sin_commit, input.commit?.trim())
    if (!cierre.ok) return { deny: 'flujo-work: fase ' + input.fase + ' sin cerrar: ' + cierre.motivo }
    await save($, { ...s, justCommitted: input.fase, desde: s.desde || s.ultimoCierre, ultimoCierre: await $.clock.now(), cerrados: [...s.cerrados, ...(cierre.shas ?? [])].slice(-200) })
    $.ui.toast('✓ Fase ' + input.fase + ' cerrada: ' + input.resumen, { timeoutMs: 8000 })
    await refreshAdvice($)
    return { result: 'Fase ' + input.fase + ' registrada (' + cierre.nota + '). Seguí con la fase siguiente del plan.' }
  })

  on('command.run', { command: ['sin-protocolo', 'protocolo', 'plan-ok'] }, async ($, e) => {
    const s = await load($)
    if (e.command === 'sin-protocolo') {
      await save($, { ...s, disabled: true })
      $.ui.status(undefined)
      return { text: 'Flujo de fases apagado en esta sesión (los commits con Co-Authored-By siguen bloqueados).' }
    }
    if (e.command === 'protocolo') {
      await save($, { ...s, disabled: false })
      return { text: 'Flujo de fases encendido.', context: ['Dani volvió a encender el flujo de fases: plan aprobado antes de editar, commit propio al cerrar cada fase y nada de git push.'] }
    }
    await save($, { ...s, planApproved: true, planAprobadoEn: await $.clock.now() })
    return { text: 'Plan dado por aprobado: la edición está habilitada.', context: ['Dani aprobó el plan; podés empezar la primera fase.'] }
  })
}

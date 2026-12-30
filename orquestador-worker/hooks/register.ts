import type { EngineInterface, Register } from 'claude-code'
import { scriptProhibido } from './scripts.ts'
import { FALTA_SKILL, SKILL_UI, SUGERIR_IMPECCABLE, avisoCapturas, esSkillUI, esUI } from './ui.ts'
import { TIPOS, llevaPedido, agregadoInvalido, aprobacionInvalida, armarMensaje, elegirPar, mensajeInvalido, otroRol, parseLineas, sumarArchivos, tocaServidor, archivosDeCorreccion, conCorreccion, habilitarCorreccion, SIN_PERMISO } from './canal.ts'
import { empezarAMedir, huboCompactacion } from './contexto.ts'
import { destinosBash, normalizarRuta } from './bash.ts'
import type { Aprobacion, Ficha, Mensaje, Par, Permiso } from './canal.ts'
import { citaVerificada, citasFalsas, controlDeArchivos, parseRamas, pasoDeRama, permitidaEnPausa, respuestasDe, sumarDicho, ultimosDichos } from './controles.ts'
import type { Rama } from './controles.ts'
import { enCola, resumir, soltarFrenados, sumarCorreccion, sumarEntrada, trabado, verPuntos, verRegistro } from './seguimiento.ts'
import type { Entrada, Punto, Viva } from './seguimiento.ts'

// Dos sesiones sobre el mismo repo (el método de Dani):
//   /orquestador: lee, revisa, mantiene los Google Docs del plan y baja sus copias; no toca código ni git
//   /worker:      hace todo lo del repo; lee las copias de los Docs y nunca las edita (ni los Docs)
//   /sin-rol:     la sesión con poderes: sin rol, sin bloqueos y sin el protocolo de flujo-work
// Las dos se hablan solas con mcp__orquestador-worker__enviar, y el orquestador habilita la edición del
// worker con mcp__orquestador-worker__aprobar_plan (ver canal.ts). Dani decide negocio y funcionalidad,
// pushea, mergea y corre los comandos de los servidores.
// Sin ningún comando la sesión es «normal»: sin rol, pero con el protocolo de flujo-work.
// La config de cada repo vive en <repo>/.claude/equipo.md (frontmatter + texto libre).
// La marca ~/.claude/state/orquestador-worker/<sesión> dice orquestador, worker o sin-rol (sin archivo,
// o vacío en las marcas viejas = normal). La leen flujo-work y el applet de monitor-terminales.
// Las reglas del rol entran como context de prompt.submit (prompt.compose está bypasseado para tier user).

export type Rol = 'orquestador' | 'worker'

export type Equipo = { proyecto: string; copias: string; ramaBase: string; texto: string }

const ETIQUETA: Record<Rol, string> = { orquestador: '🎼 Orquestador', worker: '🔧 Worker' }
const SIN_ROL = '⚡ Sin rol'

// Las tools de Google que escriben: solo el orquestador las usa
const GOOGLE_ESCRIBE = /^mcp__.*Google_(?:Docs|Drive|Sheets)__(?:update_doc|create_file|update_file|copy_file|trash_file|share_file|batch_update|update_values|append_values)$/

// Archivos de Claude fuera del repo (plan de modo plan, memorias): siempre editables
const CLAUDE_PROPIO = /\/\.claude\/(?:plans|projects)\//

const ENVIAR = 'mcp__orquestador-worker__enviar' as const
const APROBAR = 'mcp__orquestador-worker__aprobar_plan' as const

// El estado del canal: lo escribe solo este mod, no el modelo
const ESTADO_CANAL = /\/\.claude\/state\/orquestador-worker(?:\/|$)/
const NO_ESTADO = 'orquestador-worker: el estado de los roles y las aprobaciones lo escribe solo el mod. Los planes se aprueban con aprobar_plan.'

// --- helpers puros -------------------------------------------------------

/** Frontmatter `clave: valor` + cuerpo. Sin frontmatter, todo es cuerpo y se usan los valores por defecto. */
export function parseEquipo(md: string): Equipo {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(md.replace(/\r\n/g, '\n'))
  const campos: Record<string, string> = {}
  for (const linea of (m?.[1] ?? '').split('\n')) {
    const kv = /^\s*([\w-]+)\s*:\s*(.*?)\s*$/.exec(linea)
    if (kv) campos[kv[1]!] = kv[2]!.replace(/^["']|["']$/g, '')
  }
  const texto = (m ? m[2]! : md).trim()
  const titulo = /^#\s+(.+)$/m.exec(texto)?.[1]?.trim()
  return {
    proyecto: campos.proyecto || titulo || '(sin nombre)',
    copias: (campos.copias || 'auditoria/docs_google').replace(/^\.?\/+|\/+$/g, ''),
    ramaBase: campos.rama_base || 'main',
    texto,
  }
}

export function armarPrompt(rol: Rol, plantilla: string, equipo: Equipo | null, root: string): string {
  const config = equipo
    ? [
        '## Configuración de este repo (' + root + '/.claude/equipo.md)',
        '- Proyecto: ' + equipo.proyecto,
        '- Carpeta de copias de los Docs: ' + root + '/' + equipo.copias + '/',
        '- Rama base: ' + equipo.ramaBase,
        '',
        equipo.texto,
      ].join('\n')
    : '## Configuración de este repo\nFALTA ' + root + '/.claude/equipo.md: no sabés los IDs de los Docs ni las reglas propias. Avisale a Dani y no inventes; mientras tanto, la carpeta de copias es ' + root + '/auditoria/docs_google/.'
  return plantilla.trim() + '\n\n' + config + '\n\nRol activo: ' + ETIQUETA[rol] + ' (lo cambia /orquestador, /worker o /sin-rol).'
}

function dentro(path: string, dir: string): boolean {
  const d = dir.replace(/\/+$/, '') + '/'
  return (path + '/').startsWith(d)
}

/** ¿Puede este rol editar `path` (absoluto)? */
export function edicionPermitida(rol: Rol, path: string, root: string, copias: string): boolean {
  if (CLAUDE_PROPIO.test(path)) return true
  const enCopias = root !== '' && dentro(path, root + '/' + copias)
  return rol === 'orquestador' ? enCopias : !enCopias
}

// `git` con sus opciones globales, seguido del subcomando
const GIT = String.raw`(?:^|[;&|(\n]\s*|\b(?:sudo|env|command)\s+)git(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--?[\w-]+(?:=\S+)?))*\s+`
const GIT_ESCRIBE = String.raw`(?:commit|checkout|switch|merge|rebase|reset|stash|cherry-pick|revert|add|rm|mv|restore|pull|push|tag|am|apply|clean|worktree\s+(?:add|remove|move)|branch\s+(?:-[dDmMcCf]\b|--(?:delete|move|copy|force)))(?![\w-])`

/** Un git que cambia el repo (rama, índice, working tree, historia o remoto). */
export function gitQueEscribe(comando: string): boolean {
  return new RegExp(GIT + GIT_ESCRIBE).test(comando)
}

/** Lo que escribe un comando, tal como está escrito. */
export function escriturasBash(comando: string): string[] {
  return destinosBash(comando, '/').map(d => d.texto)
}

export type Llamada = { tool: string; file_path?: string; notebook_path?: string; command?: string }

/** El motivo del bloqueo, o undefined si el rol puede hacer la llamada. */
export function bloqueo(rol: Rol, e: Llamada, root: string, cwd: string, copias: string, home = ''): string | undefined {
  const absoluto = (p: string) => normalizarRuta(p.startsWith('/') ? p : cwd + '/' + p)
  const carpeta = root + '/' + copias + '/'
  if (e.tool === 'Edit' || e.tool === 'Write' || e.tool === 'NotebookEdit') {
    const path = absoluto(String(e.file_path ?? e.notebook_path ?? ''))
    if (ESTADO_CANAL.test(path)) return NO_ESTADO
    if (edicionPermitida(rol, path, root, copias)) return undefined
    return rol === 'orquestador'
      ? 'orquestador-worker: el orquestador no edita el repo, solo las copias de los Docs en ' + carpeta + '. Pasale el cambio al worker con mcp__orquestador-worker__enviar.'
      : 'orquestador-worker: el worker no edita las copias de los Docs (' + carpeta + '): las baja el orquestador. Poné en tu informe qué habría que corregir.'
  }
  if (e.tool === 'Bash') {
    const comando = String(e.command ?? '')
    if (tocaServidor(comando)) {
      return 'orquestador-worker: en los servidores solo se lee. Los comandos que cambian algo los corre Dani: ' + (rol === 'orquestador' ? 'dáselos de a uno y esperá la salida.' : 'mandáselos al orquestador en tu informe, en orden y con cómo verificar cada uno.') + ' Si el tuyo solo leía, el mod se equivocó: no lo repitas de otra forma ni se lo pases a la otra sesión. Decíselo a Dani y preguntale si lo corre él.'
    }
    if (rol === 'orquestador' && gitQueEscribe(comando)) {
      return 'orquestador-worker: el orquestador no cambia ramas, índice ni historia (git solo para leer: log, diff, show, status, fetch). Eso lo hace el worker.'
    }
    for (const d of destinosBash(comando, cwd, home)) {
      if (ESTADO_CANAL.test(d.ruta) || /\.claude\/state\/orquestador-worker/.test(d.texto)) return NO_ESTADO
      // Los temporales son libres, salvo que el repo mismo esté en /tmp
      if (/^\/(?:tmp|dev)\//.test(d.ruta) && !(root && dentro(d.ruta, root))) continue
      const enCopias = dentro(d.ruta, root + '/' + copias)
      // De una ruta que no se conoce entera, el worker solo se frena si el comando nombra las copias
      const dudosa = !d.exacta && !enCopias && (rol === 'orquestador' || (carpeta.startsWith(d.ruta) && comando.includes(copias)))
      if (dudosa && !CLAUDE_PROPIO.test(d.ruta)) {
        return 'orquestador-worker: no puedo saber dónde escribe ' + d.texto + '. Si es un lugar permitido, repetí el comando con la ruta completa. El ' + rol + (rol === 'orquestador' ? ' solo escribe en ' : ' no escribe en ') + carpeta + '.'
      }
      if (d.exacta || enCopias ? !edicionPermitida(rol, d.ruta, root, copias) : false) {
        const cual = d.texto + (d.texto === d.ruta ? '' : ' → ' + d.ruta)
        return rol === 'orquestador'
          ? 'orquestador-worker: esto lo hace el worker. Pasáselo con ' + ENVIAR + '; no lo acomodes a otra carpeta. El orquestador solo escribe en ' + carpeta + ', y ahí van las copias de los Docs (este comando escribe ' + cual + ').'
          : 'orquestador-worker: el worker no escribe en ' + carpeta + ' (este comando escribe ' + cual + ').'
      }
    }
    return undefined
  }
  if (rol === 'worker' && GOOGLE_ESCRIBE.test(e.tool)) {
    return 'orquestador-worker: el worker no edita los Docs ni el Drive: eso lo hace el orquestador. Poné en tu informe qué iría en el Doc.'
  }
  return undefined
}

// --- estado y entorno ----------------------------------------------------

// inyectado: las reglas ya viajaron como context en un prompt; sinRol: corrió /sin-rol (sesión con poderes)
type Estado = { rol: Rol | null; root: string; copias: string; proyecto: string; prompt: string; inyectado: boolean; sinRol?: boolean }
const VACIO: Estado = { rol: null, root: '', copias: 'auditoria/docs_google', proyecto: '', prompt: '', inyectado: false }

async function clave($: EngineInterface): Promise<string> {
  return 'rol:' + (await $.session.id())
}

async function cargar($: EngineInterface): Promise<Estado> {
  return { ...VACIO, ...(((await $.store.get(await clave($))) as Partial<Estado> | undefined) ?? {}) }
}

async function guardar($: EngineInterface, s: Estado) {
  await $.store.set(await clave($), s)
}

async function sh($: EngineInterface, argv: string[]): Promise<string> {
  try {
    const r = await $.process.run(argv, { timeoutMs: 5000 })
    return r.exitCode === 0 ? r.stdout.trim() : ''
  } catch {
    return ''
  }
}

async function repoRoot($: EngineInterface): Promise<string> {
  return (await sh($, ['git', 'rev-parse', '--show-toplevel'])) || (await $.session.cwd()).replace(/\/+$/, '')
}

async function leer($: EngineInterface, path: string): Promise<string | null> {
  try {
    return String(await $.fs.read(path))
  } catch {
    return null
  }
}

/** Marca leída por flujo-work (el orquestador y sin-rol no pasan por el protocolo de fases) y por el monitor. */
async function publicarRol($: EngineInterface, rol: Rol | 'sin-rol') {
  const home = (await $.env.get('HOME')) ?? ''
  if (!home) return
  const path = home + '/.claude/state/orquestador-worker/' + (await $.session.id())
  try {
    await $.fs.write(path, rol)
  } catch {
    // sin marca, flujo-work trata la sesión como siempre
  }
}

// --- canal ---------------------------------------------------------------

async function dirCanal($: EngineInterface): Promise<string> {
  return ((await $.env.get('HOME')) ?? '') + '/.claude/state/orquestador-worker/canal'
}

async function miFicha($: EngineInterface, rol: Rol, root: string): Promise<Ficha> {
  const comun = await sh($, ['git', '-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  return { sesion: await $.session.id(), rol, root, comun }
}

/** Anota esta sesión en el canal para que la otra la encuentre. */
async function publicarFicha($: EngineInterface, rol: Rol, root: string) {
  try {
    const ficha = await miFicha($, rol, root)
    await $.fs.write((await dirCanal($)) + '/' + ficha.sesion + '.ficha.json', JSON.stringify(ficha) + '\n')
  } catch (err) {
    $.ui.log('orquestador-worker: no pude anotar la sesión en el canal: ' + (err instanceof Error ? err.message : String(err)))
  }
}

/** El registro propio de Claude de las sesiones abiertas (lo que imprime `claude agents --json`). */
async function sesionesVivas($: EngineInterface): Promise<Viva[]> {
  return parseLineas<Viva>(await sh($, ['bash', '-c', 'for f in "$HOME"/.claude/sessions/*.json; do kill -0 "$(basename "$f" .json)" 2>/dev/null && { cat "$f"; echo; }; done; true']))
}

/** La otra sesión del par, según las fichas y las sesiones de Claude que siguen vivas. */
async function buscarPar($: EngineInterface, s: Estado, vivas?: readonly Viva[]): Promise<Par> {
  const yo = await miFicha($, s.rol!, s.root)
  const fichas = await sh($, ['bash', '-c', 'cat "$1"/*.ficha.json 2>/dev/null; true', 'canal', await dirCanal($)])
  return elegirPar(yo, parseLineas<Ficha>(fichas), new Set((vivas ?? (await sesionesVivas($))).map(v => v.sessionId)))
}

async function leerPermiso($: EngineInterface, sesion: string): Promise<Permiso | null> {
  const texto = await leer($, (await dirCanal($)) + '/' + sesion + '.permiso.json')
  return texto === null ? null : (parseLineas<Permiso>(texto)[0] ?? null)
}

async function escribirPermiso($: EngineInterface, sesion: string, estado: Permiso['estado'], plan: string, resto: Partial<Permiso> = {}) {
  await grabarPermiso($, sesion, { ...resto, estado, plan, at: await $.clock.now() })
}

/** Sin cambiar `at`: flujo-work lo compara con el /plan-ok de Dani y gana lo último. */
async function grabarPermiso($: EngineInterface, sesion: string, permiso: Permiso) {
  await $.fs.write((await dirCanal($)) + '/' + sesion + '.permiso.json', JSON.stringify(permiso) + '\n')
}

// --- lo que dijo Dani ----------------------------------------------------
// Por repo y no por sesión: sobrevive a /clear. Una lista por rol, para que las dos sesiones no se pisen.

const claveDichos = (root: string, rol: Rol) => 'dichos:' + rol + ':' + root

/** Lo tipeado por la persona (terminal o Remote Control). Nunca lo de otra sesión, otro mod o el modelo. */
const esDani = (origin: { kind: string } | undefined) => origin?.kind === 'composer' || origin?.kind === 'bridge'

async function leerDichos($: EngineInterface, root: string): Promise<string[]> {
  const listas = await Promise.all((['worker', 'orquestador'] as const).map(async rol => ((await $.store.get(claveDichos(root, rol))) as string[] | undefined) ?? []))
  return listas.flat()
}

async function anotarDichos($: EngineInterface, s: { rol: Rol | null; root: string }, textos: readonly string[]) {
  if (!s.rol) return
  const k = claveDichos(s.root, s.rol)
  let dichos = ((await $.store.get(k)) as string[] | undefined) ?? []
  for (const t of textos) dichos = sumarDicho(dichos, t)
  await $.store.set(k, dichos)
  // Habló Dani en la terminal del orquestador: los puntos frenados por el tope se destraban
  if (s.rol === 'orquestador' && textos.length) await guardarPuntos($, s.root, soltarFrenados(await leerPuntos($, s.root)))
}

// --- seguimiento ---------------------------------------------------------

const clavePuntos = (root: string) => 'puntos:' + root
const claveRegistro = (root: string, rol: Rol) => 'registro:' + rol + ':' + root

async function leerPuntos($: EngineInterface, root: string): Promise<Punto[]> {
  return ((await $.store.get(clavePuntos(root))) as Punto[] | undefined) ?? []
}

async function guardarPuntos($: EngineInterface, root: string, puntos: Punto[]) {
  await $.store.set(clavePuntos(root), puntos)
}

async function leerRegistro($: EngineInterface, root: string): Promise<Entrada[]> {
  const listas = await Promise.all((['worker', 'orquestador'] as const).map(async rol => ((await $.store.get(claveRegistro(root, rol))) as Entrada[] | undefined) ?? []))
  return listas.flat().sort((a, b) => a.at - b.at)
}

async function anotar($: EngineInterface, s: Estado, e: Omit<Entrada, 'at' | 'rol'>) {
  const k = claveRegistro(s.root, s.rol!)
  await $.store.set(k, sumarEntrada(((await $.store.get(k)) as Entrada[] | undefined) ?? [], { ...e, at: await $.clock.now(), rol: s.rol! }))
}

// Lo último avisado, para no repetir el mismo aviso cada minuto
let avisado = ''

/** Corre cada minuto en el orquestador: si los dos quedaron quietos con algo pendiente, le avisa a Dani. */
async function vigilar($: EngineInterface) {
  const s = await cargar($)
  if (s.rol !== 'orquestador') return
  const yo = await $.session.id()
  if (await enPausa($, yo)) return
  const vivas = await sesionesVivas($)
  const par = await buscarPar($, s, vivas)
  const ultima = (await leerRegistro($, s.root)).pop()
  const de = (id: string) => vivas.find(v => v.sessionId === id)
  const motivo = trabado(ultima, de(yo), par.ok ? de(par.sesion) : undefined, await $.clock.now())
  const clave = motivo ? ultima!.at + motivo : ''
  if (clave === avisado) return
  avisado = clave
  if (!motivo) return mostrarEstado($, s, false)
  $.ui.status('⚠ ' + motivo + ' · ' + ETIQUETA.orquestador + ' · ' + s.proyecto)
  $.ui.toast('⚠ ' + s.proyecto + ': ' + motivo, { timeoutMs: 15000 })
  await sh($, ['notify-send', '-a', 'Claude', s.proyecto + ': se trabaron', motivo])
}

// --- control de archivos -------------------------------------------------

async function ramasDe($: EngineInterface, root: string): Promise<Record<string, string>> {
  return parseRamas(await sh($, ['git', '-C', root, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads']))
}

/** Lo que cambió en git desde que el worker mandó el plan. Vacío si no hay con qué comparar. */
async function cambios($: EngineInterface, s: Estado, permiso: Permiso | null): Promise<{ ramas: Rama[]; sueltos: string[] } | undefined> {
  if (!permiso?.archivos || !permiso.ramas) return undefined
  const antes = permiso.ramas
  const ahora = await ramasDe($, s.root)
  if (!Object.keys(ahora).length) return undefined
  const ramas: Rama[] = []
  for (const [rama, sha] of Object.entries(ahora)) {
    if (antes[rama] === sha) continue
    // Lo que ya está en el remoto lo trajo un merge, no el worker: de un merge cuenta solo lo que se resolvió a
    // mano (--cc). La copia remota de la misma rama no se descuenta: pushearla no puede esconder archivos
    const salida = await sh($, ['git', '-C', s.root, '-c', 'core.quotePath=false', 'log', '--ignore-missing', '--cc', '--name-only', '--format=', sha, '--not', ...new Set(Object.values(antes)), '--exclude=*/' + rama, '--remotes'])
    const archivos = salida.split('\n').filter(Boolean)
    if (archivos.length) ramas.push({ rama, archivos })
  }
  // Las ramas viven en cualquiera de los worktrees: se mira cada uno donde está una rama que cambió
  const arboles = (await sh($, ['git', '-C', s.root, 'worktree', 'list', '--porcelain'])).split('\n\n').flatMap(b => {
    const dir = /^worktree (.+)$/m.exec(b)?.[1]
    const rama = /^branch refs\/heads\/(.+)$/m.exec(b)?.[1]
    return dir && rama && ramas.some(r => r.rama === rama) ? [dir] : []
  })
  const sueltos: string[] = []
  for (const dir of arboles) {
    const estado = await $.process.run(['git', '-C', dir, '-c', 'core.quotePath=false', 'status', '--porcelain'], { timeoutMs: 5000 })
    for (const l of estado.stdout.split('\n')) {
      const archivo = l.slice(3)
      if (archivo && !(archivo + '/').startsWith(s.copias + '/')) sueltos.push((dir === s.root ? '' : dir + '/') + archivo)
    }
  }
  return { ramas, sueltos }
}

/** Compara esos cambios con el plan, y dice si alguno es de UI. */
async function control($: EngineInterface, s: Estado, permiso: Permiso | null, paso: string): Promise<{ texto: string; ui: boolean } | undefined> {
  const c = await cambios($, s, permiso)
  if (!c) return undefined
  const otros = [...new Set((await leerRegistro($, s.root)).map(e => e.paso))]
  const ajena = (rama: string) => pasoDeRama(rama, paso, otros)
  return {
    texto: controlDeArchivos(permiso!.archivos!, c.ramas, c.sueltos, ajena),
    ui: [...c.ramas.filter(r => !ajena(r.rama)).flatMap(r => r.archivos), ...c.sueltos].some(esUI),
  }
}

// --- UI ------------------------------------------------------------------

// Los pasos en los que el worker ya pasó la skill. Vacío: la pasó planeando, antes de tener paso
const claveSkill = (sesion: string) => 'skill-ui:' + sesion
// Las capturas que el orquestador todavía no abrió
const claveCapturas = (sesion: string) => 'capturas:' + sesion

const lista = async ($: EngineInterface, clave: string): Promise<string[]> => ((await $.store.get(clave)) as string[] | undefined) ?? []

const pasosDe = (p: Permiso | null): string[] => [p?.paso ?? '', ...(p?.correccion ? [p.correccion.paso] : [])]

/** Solo se exige si la skill está instalada: el mod no puede pedir algo que no hay. */
async function haySkillUI($: EngineInterface, root: string): Promise<boolean> {
  const home = (await $.env.get('HOME')) ?? ''
  for (const base of [home, root]) if ((await leer($, base + '/.claude/skills/' + SKILL_UI + '/SKILL.md')) !== null) return true
  return false
}

/** ¿El worker va a escribir UI sin haber pasado la skill en este paso? */
async function faltaSkill($: EngineInterface, s: Estado, e: Llamada): Promise<boolean> {
  const cwd = await $.session.cwd()
  const rutas = e.tool === 'Bash' ? destinosBash(String(e.command ?? ''), cwd, (await $.env.get('HOME')) ?? '').map(d => d.ruta)
    : e.tool === 'Edit' || e.tool === 'Write' ? [String(e.file_path ?? '')] : []
  if (!rutas.some(r => esUI(r) && (!r.startsWith('/tmp/') || dentro(r, s.root))) || !(await haySkillUI($, s.root))) return false
  const yo = await $.session.id()
  const hechos = await lista($, claveSkill(yo))
  return !pasosDe(await leerPermiso($, yo)).some(p => hechos.includes(p))
}

/** La primera vez que un plan toca UI en este repo, si nadie usó Impeccable todavía. */
async function primeraUI($: EngineInterface, s: Estado, archivos: readonly string[]): Promise<string | undefined> {
  if (!archivos.some(esUI)) return undefined
  const clave = 'ui-vista:' + ((await miFicha($, s.rol!, s.root)).comun || s.root)
  if ((await $.store.get(clave)) || (await sh($, ['find', s.root, '-maxdepth', '1', '-name', '.impeccable']))) return undefined
  return clave
}

// --- pausa ---------------------------------------------------------------

async function enPausa($: EngineInterface, sesion: string): Promise<boolean> {
  const texto = await leer($, (await dirCanal($)) + '/' + sesion + '.pausa.json')
  return texto !== null && parseLineas<{ pausado: boolean }>(texto)[0]?.pausado === true
}

async function ponerPausa($: EngineInterface, sesion: string, pausado: boolean) {
  await $.fs.write((await dirCanal($)) + '/' + sesion + '.pausa.json', JSON.stringify({ pausado }) + '\n')
}

function mostrarEstado($: EngineInterface, s: Estado, pausado: boolean) {
  if (s.rol) $.ui.status((pausado ? '⏸ EN PAUSA · ' : '') + ETIQUETA[s.rol] + ' · ' + s.proyecto)
}

async function pausar($: EngineInterface, s: Estado, pausado: boolean, mensaje: string): Promise<{ text: string; context?: string[] }> {
  const par = await buscarPar($, s)
  await ponerPausa($, await $.session.id(), pausado)
  if (par.ok) await ponerPausa($, par.sesion, pausado)
  mostrarEstado($, s, pausado)
  const solo = par.ok ? '' : ' Solo en esta sesión: ' + par.motivo
  if (pausado) {
    return {
      text: '⏸ En pausa' + (par.ok ? ' las dos sesiones' : '') + ': sin mensajes, ediciones ni comandos hasta /seguir. Lo que ya estaba corriendo termina.' + solo,
      context: ['Dani puso /pausa. Contestale lo que pregunte, pero no avances con el trabajo hasta que corra /seguir.'],
    }
  }
  const texto = 'Dani corrió /seguir: se levantó la pausa. ' + (mensaje ? 'Dijo: «' + mensaje + '»' : 'Seguí donde estabas; si no tenías nada pendiente, no hagas nada.')
  const fallo = par.ok ? await mandar($, par.sesion, texto) : undefined
  $.clock.after(0, () => void $.prompt.submit({ text: texto }))
  return { text: '▶ Sin pausa: ' + (par.ok ? 'siguen las dos sesiones.' : 'sigue esta sesión.') + solo + (fallo ? ' No pude avisarle a la otra: ' + fallo : '') }
}

/** Manda por el canal. El motivo si no llegó. */
async function mandar($: EngineInterface, sesion: string, text: string): Promise<string | undefined> {
  const r = await $.session.send({ to: { sessionId: sesion }, text })
  return r.isDelivered ? undefined : r.reason
}

async function enviar($: EngineInterface, s: Estado, m: Mensaje): Promise<{ deny: string } | { result: string }> {
  const rol = s.rol!
  const invalido = mensajeInvalido(rol, m)
  if (invalido) return { deny: 'orquestador-worker: ' + invalido }
  // En una respuesta es opcional, pero si viene también se comprueba: el worker la toma como el OK de Dani
  const conCita = llevaPedido(m.tipo) || (m.tipo === 'respuesta' && !!m.palabras_de_dani?.trim())
  if (conCita) {
    const dichos = await leerDichos($, s.root)
    if (!citaVerificada(m.palabras_de_dani!, dichos)) {
      await anotar($, s, { tipo: 'rechazo', paso: m.paso.trim(), resumen: (m.tipo === 'respuesta' ? 'la ' : 'el ') + m.tipo + ' no citaba lo que escribiste: «' + resumir(m.palabras_de_dani!) + '»' })
      return { deny: 'orquestador-worker: eso no es lo que escribió Dani. palabras_de_dani va copiado textual, sin agregados tuyos.\n' + ultimosDichos(dichos) }
    }
  }
  const par = await buscarPar($, s)
  if (!par.ok) return { deny: 'orquestador-worker: ' + par.motivo }
  let cuenta = ''
  const paso = m.paso.trim()
  const paraCorregir = m.tipo === 'correccion' ? archivosDeCorreccion(m) : []
  if (paraCorregir.length && !(await leerRegistro($, s.root)).some(r => r.tipo === 'aprobado' && r.paso === paso)) {
    return { deny: 'orquestador-worker: archivos en una correccion habilita la edición, y solo vale para un paso con un plan que ya aprobaste. De ' + paso + ' no hay ninguno: mandá la correccion sin archivos y esperá el plan.' }
  }
  // Si el mensaje no llega, todo vuelve a como estaba
  const deshacer: (() => Promise<void>)[] = []
  if (m.tipo === 'correccion') {
    const puntos = await leerPuntos($, s.root)
    const c = sumarCorreccion(puntos, m.puntos!)
    await guardarPuntos($, s.root, c.puntos)
    if (!c.ok) {
      await anotar($, s, { tipo: 'rechazo', paso: m.paso.trim(), resumen: 'tope de correcciones en ' + c.agotados.map(a => '«' + a + '»').join(', ') })
      return { deny: 'orquestador-worker: ya van 3 correcciones por ' + c.agotados.map(a => '«' + a + '»').join(', ') + '. Frená: contale a Dani qué pasa y qué opciones hay. No le cambies el nombre al punto; se destraba cuando Dani conteste. Los otros puntos los podés mandar aparte.' }
    }
    deshacer.push(() => guardarPuntos($, s.root, puntos))
    cuenta = ' Correcciones: ' + verPuntos(c.puntos) + '.'
  }
  let planId: string | undefined
  let primera: string | undefined
  let esAgregado = false
  const yo = await $.session.id()
  if (m.tipo === 'plan') {
    // Un plan nuevo vuelve a cerrar la edición hasta que lo aprueben
    primera = await primeraUI($, s, m.archivos!)
    const hechos = await lista($, claveSkill(yo))
    if (hechos.includes('')) await $.store.set(claveSkill(yo), [...hechos.filter(h => h), paso])
    planId = m.paso.trim().replace(/\s+/g, '-') + '-' + (await $.clock.now()).toString(36)
    // Si ya venía trabajando en este paso, se sigue comparando desde el principio del paso
    const previo = await leerPermiso($, yo)
    // El plan de un agregado no cierra lo que ya estaba aprobado
    const aCorreccion = previo?.agregado?.correccion === true && previo.correccion?.paso === m.paso.trim()
    esAgregado = aCorreccion || (previo?.estado === 'aprobado' && previo.paso === m.paso.trim() && previo.agregado !== undefined && !previo.agregado.correccion)
    const ramas = (previo?.estado !== 'revocado' && previo?.paso === m.paso.trim() && previo.ramas) || (await ramasDe($, s.root))
    if (aCorreccion) await grabarPermiso($, yo, { ...previo!, agregado: { plan: planId, archivos: m.archivos!, correccion: true } })
    else if (esAgregado) await escribirPermiso($, yo, 'aprobado', previo!.plan, { ...previo, agregado: { plan: planId, archivos: m.archivos! } })
    else await escribirPermiso($, yo, 'pendiente', planId, { paso: m.paso.trim(), archivos: m.archivos!, ramas, ...(previo?.correccion ? { correccion: previo.correccion } : {}) })
  }
  // Un pedido nuevo necesita su propio plan: lo aprobado antes no vale
  if (m.tipo === 'pedido') {
    // Salvo una corrección a medias de otro paso: sigue valiendo para los archivos que nombró
    const antes = await leerPermiso($, par.sesion)
    const puntos = await leerPuntos($, s.root)
    deshacer.push(() => grabarPermiso($, par.sesion, antes ?? SIN_PERMISO), () => guardarPuntos($, s.root, puntos))
    const c = antes?.correccion
    await escribirPermiso($, par.sesion, 'revocado', '', c && c.paso !== paso ? { correccion: c } : {})
    await guardarPuntos($, s.root, [])
  }
  if (m.tipo === 'siguiente') {
    const p = await leerPermiso($, par.sesion)
    if (p?.estado === 'aprobado' && p.paso === paso) return { deny: 'orquestador-worker: ' + paso + ' es el paso que el worker tiene en marcha. Si le sumás algo, va como agregado; si lo cambia, como pedido.' }
  }
  // Un agregado se suma a lo aprobado: el worker sigue trabajando mientras planea lo nuevo
  if (m.tipo === 'agregado') {
    const permiso = await leerPermiso($, par.sesion)
    const invalida = agregadoInvalido(m.paso, permiso)
    if (invalida) return { deny: 'orquestador-worker: ' + invalida }
    if (permiso!.estado === 'aprobado' && permiso!.paso === paso) await escribirPermiso($, par.sesion, 'aprobado', permiso!.plan, { ...permiso, agregado: { plan: '', archivos: [] } })
    // Con una corrección abierta, lo demás queda como está: puede ser el plan de otro paso
    else await grabarPermiso($, par.sesion, { ...permiso!, agregado: { plan: '', archivos: [], correccion: true } })
    deshacer.push(() => grabarPermiso($, par.sesion, permiso!))
  }
  if (paraCorregir.length) {
    const antes = await leerPermiso($, par.sesion)
    await grabarPermiso($, par.sesion, habilitarCorreccion(antes, paso, paraCorregir, await ramasDe($, s.root)))
    deshacer.push(() => grabarPermiso($, par.sesion, antes ?? SIN_PERMISO))
  }
  const mio = m.tipo === 'informe' ? await leerPermiso($, yo) : null
  const corregido = mio?.correccion?.paso === paso ? mio.correccion : undefined
  // El plan aprobado puede ser de otro paso: compararlo con ése daría avisos falsos
  const deOtro = mio?.archivos && !corregido && mio.paso !== undefined && mio.paso !== paso
  const visto = m.tipo === 'informe' && !deOtro ? await control($, s, corregido ? conCorreccion(mio!) : mio, paso) : undefined
  if (visto?.ui) {
    if ((await haySkillUI($, s.root)) && !(await lista($, claveSkill(yo))).includes(paso)) return { deny: 'orquestador-worker: ' + FALTA_SKILL }
    if (!m.capturas) return { deny: 'orquestador-worker: este informe toca UI. Mandá en capturas las imágenes de cómo quedó cada pantalla que cambió, con la ruta completa, después de mirarlas vos. Si no cambia nada de lo que se ve, mandá capturas: [].' }
    for (const c of m.capturas) if (!(await sh($, ['find', c, '-size', '+0']))) return { deny: 'orquestador-worker: no existe la captura ' + c + '.' }
  }
  const revision = m.tipo !== 'informe' ? undefined : deOtro
    ? 'CONTROL DEL MOD: no comparé archivos, porque el plan que tiene el worker es de ' + mio!.paso + ' y este informe es de ' + paso + '. Si este paso cambió algo, miralo en git.'
    : visto && visto.texto + (visto.ui ? '\n\n' + avisoCapturas(m.capturas!) : '')
  const fallo = await mandar($, par.sesion, armarMensaje(rol, m, planId, primera ? SUGERIR_IMPECCABLE : revision, esAgregado))
  if (fallo) {
    for (const d of deshacer) await d()
    return { deny: 'orquestador-worker: el mensaje no llegó: ' + fallo }
  }
  if (primera) await $.store.set(primera, true)
  if (visto?.ui) await $.store.set(claveCapturas(par.sesion), m.capturas!)
  // Le corrigieron la UI: la skill va de nuevo
  if (paraCorregir.some(esUI)) await $.store.set(claveSkill(par.sesion), (await lista($, claveSkill(par.sesion))).filter(p => p !== paso))
  // Con el informe se termina lo que habilitó la corrección
  // salvo que falte el plan de un agregado a esa corrección: ahí se cierra con el informe siguiente
  if (corregido && !mio!.agregado?.correccion) {
    const { correccion: _c, ...sin } = mio!
    await grabarPermiso($, yo, sin)
  }
  await anotar($, s, {
    tipo: m.tipo,
    paso: m.paso.trim(),
    resumen: (revision?.includes('⚠') ? '⚠ con archivos fuera del plan · ' : '') + (conCita ? '«' + resumir(m.palabras_de_dani!) + '»' : m.tipo === 'correccion' ? resumir(m.puntos!.join(', ')) + (paraCorregir.length ? ' · habilita ' + paraCorregir.join(', ') : '') : resumir(m.texto)),
  })
  if (m.tipo === 'avance') return { result: 'Enviado al orquestador. Seguí con lo tuyo: un avance no espera respuesta.' }
  const cola = m.tipo === 'informe' ? enCola(await leerRegistro($, s.root)) : []
  if (cola.length) cuenta += ' Tenés en cola: ' + cola.join(', ') + '. Si ya terminaste lo que estaba en marcha y Dani no pidió cerrar, seguí con su plan.'
  return { result: 'Enviado al ' + otroRol(rol) + '.' + cuenta + ' Terminá tu turno: la respuesta te llega sola, no consultes ni esperes en un bucle.' }
}

async function aprobar($: EngineInterface, s: Estado, a: Aprobacion & { nota?: string }): Promise<{ deny: string } | { result: string }> {
  if (s.rol !== 'orquestador') return { deny: 'orquestador-worker: los planes los aprueba el orquestador (o Dani con /plan-ok).' }
  const par = await buscarPar($, s)
  if (!par.ok) return { deny: 'orquestador-worker: ' + par.motivo }
  const permiso = await leerPermiso($, par.sesion)
  const invalida = aprobacionInvalida(a, permiso)
  if (invalida) return { deny: 'orquestador-worker: ' + invalida }
  const dichos = await leerDichos($, s.root)
  const doc = await sh($, ['bash', '-c', 'cat "$1"/*.md 2>/dev/null; true', 'docs', s.root + '/' + s.copias])
  const falsas = citasFalsas(a.decisiones_de_dani, dichos, doc)
  if (falsas.length) {
    await anotar($, s, { tipo: 'rechazo', paso: permiso!.paso ?? a.plan_id, resumen: 'quiso aprobar con una cita que no sirve: ' + resumir(falsas.map(f => f.decision.decision).join(', ')) })
    return {
      deny: 'orquestador-worker: no se aprueba. Citas que no sirven:\n' +
        falsas.map(f => '- ' + f.decision.decision + ', «' + f.decision.cita + '»: ' + f.motivo).join('\n') + '\nSi Dani lo decidió, copiá la frase completa. Si no, preguntáselo: no lo decidas vos.' +
        // Lo que escribió Dani no ayuda a corregir una cita del Doc
        (falsas.some(f => f.decision.fuente !== 'doc') ? '\n' + ultimosDichos(dichos) : ''),
    }
  }
  const { estado: antes, plan: planAntes, at: _a, ...resto } = permiso!
  const { agregado, ...base } = resto
  const esAgregado = agregado?.plan === a.plan_id
  const extra = [...(esAgregado ? agregado!.archivos : []), ...(a.archivos_extra ?? [])]
  const aCorreccion = esAgregado && agregado!.correccion === true && base.correccion !== undefined
  if (aCorreccion) await grabarPermiso($, par.sesion, { ...base, estado: antes, plan: planAntes, at: permiso!.at, correccion: { ...base.correccion!, archivos: sumarArchivos(base.correccion!, extra) } })
  else await escribirPermiso($, par.sesion, 'aprobado', a.plan_id, extra.length ? { ...base, archivos: sumarArchivos(base, extra) } : base)
  const fallo = await mandar($, par.sesion, [
    '[orquestador → worker] ' + (esAgregado ? 'AGREGADO' : 'PLAN') + ' APROBADO · ' + a.plan_id,
    esAgregado
      ? 'Se suma a lo que ya tenías aprobado de este paso. Hacé las dos cosas, fase por fase, y mandá el informe al terminar.'
      : 'La edición quedó habilitada. Hacé el plan completo, fase por fase, y mandá el informe al terminar.',
    ...(a.archivos_extra?.length ? ['Archivos sumados al plan: ' + a.archivos_extra.join(', ')] : []),
    a.decisiones_de_dani.length
      ? 'Decisiones de Dani que aplican:\n' + a.decisiones_de_dani.map(d => '- ' + d.decision.trim() + ' («' + d.cita.trim() + '»' + (d.fuente === 'doc' ? ', del Doc' : '') + ')').join('\n')
      : 'Este plan no tiene decisiones de Dani. Si te aparece una, preguntá.',
    ...(a.nota?.trim() ? [a.nota.trim()] : []),
  ].join('\n\n'))
  if (fallo) {
    await grabarPermiso($, par.sesion, permiso!)
    return { deny: 'orquestador-worker: la aprobación no llegó y quedó sin efecto: ' + fallo }
  }
  await anotar($, s, {
    tipo: 'aprobado',
    paso: (aCorreccion ? base.correccion!.paso : permiso!.paso) ?? a.plan_id,
    resumen: a.decisiones_de_dani.length ? 'plan ' + a.plan_id : 'plan ' + a.plan_id + ', sin decisiones tuyas según el orquestador',
    deDani: a.decisiones_de_dani.map(d => resumir(d.decision) + ' («' + resumir(d.cita, 60) + '»' + (d.fuente === 'doc' ? ', del Doc' : '') + ')'),
    sinPreguntar: a.decidido_sin_preguntar.map(d => resumir(d, 140)),
  })
  $.ui.toast('✓ Plan aprobado: ' + a.plan_id + ' · ' + (a.decisiones_de_dani.length ? a.decisiones_de_dani.length + ' decisiones tuyas' : 'el orquestador dice que no hay decisiones tuyas'), { timeoutMs: 8000 })
  return { result: 'Plan ' + a.plan_id + ' aprobado y avisado al worker. Contale a Dani en dos líneas qué se aprobó y terminá tu turno.' }
}

const HERRAMIENTAS = [
  {
    name: 'enviar',
    title: 'Mensaje al otro rol',
    description: 'Manda un mensaje a la otra sesión del par orquestador/worker de este repo (la encuentra sola). El orquestador manda pedido, siguiente, agregado, correccion o respuesta; el worker manda plan, informe, pregunta o avance. Mandar un plan deja la edición del worker bloqueada hasta que el orquestador lo apruebe; un pedido nuevo también la bloquea. Un agregado no: suma algo a un paso con el plan aprobado sin frenar lo que ya estaba habilitado. Un siguiente es un paso nuevo que queda en cola, sin tocar lo que está en marcha. Un avance es un aviso del worker que no espera respuesta.',
    searchHint: 'orquestador worker enviar mensaje plan informe pedido pregunta',
    inputSchema: {
      type: 'object',
      properties: {
        tipo: { type: 'string', enum: [...TIPOS.orquestador, ...TIPOS.worker] },
        paso: { type: 'string', description: 'ID del paso, como F3.1a' },
        texto: { type: 'string', description: 'El mensaje completo. La otra sesión no ve tu conversación' },
        palabras_de_dani: { type: 'string', description: 'Obligatorio en un pedido, un siguiente o un agregado, y en una respuesta que lleva el OK de Dani: lo que escribió, copiado textual, sin traducir, resumir ni agregar nada. El mod lo compara con lo que escribió; para saltear una parte, «…»' },
        archivos: { type: 'array', items: { type: 'string' }, description: 'Obligatorio en un plan: rutas desde la raíz del repo que se van a crear, cambiar o borrar. Vale una carpeta terminada en / o un patrón con *, pero solo lo que de verdad vas a tocar. Al mandar el informe, el mod marca lo que quedó afuera. Opcional en una correccion de un paso que ya aprobaste: los archivos exactos que el worker puede editar para corregirlo, sin mandar otro plan' },
        capturas: { type: 'array', items: { type: 'string' }, description: 'Obligatorio en un informe que toca UI: capturas de cómo quedó cada pantalla que cambió, con la ruta completa. [] si no cambia nada de lo que se ve' },
        puntos: { type: 'array', items: { type: 'string' }, description: 'Obligatorio en una correccion: nombre corto de cada cosa que corregís. Si es la misma que ya pediste, exactamente el mismo nombre: el mod cuenta hasta 3 por punto' },
      },
      required: ['tipo', 'paso', 'texto'],
    },
  },
  {
    name: 'aprobar_plan',
    title: 'Aprobar plan del worker',
    description: 'Solo el orquestador: aprueba el último plan que mandó el worker, le habilita la edición y le avisa. Antes hay que haberlo revisado contra el pedido, el Doc y el código, y tener contestadas por Dani todas las decisiones de negocio y funcionalidad.',
    searchHint: 'orquestador aprobar plan worker habilitar edición',
    inputSchema: {
      type: 'object',
      properties: {
        plan_id: { type: 'string', description: 'El plan_id que vino con el plan' },
        decisiones_de_dani: {
          type: 'array',
          description: 'Toda decisión de negocio o funcionalidad que use este plan, con la prueba de que la tomó Dani. [] solo si el plan no cambia lo que el usuario ve o puede hacer',
          items: {
            type: 'object',
            properties: {
              decision: { type: 'string', description: 'Qué se decidió' },
              cita: { type: 'string', description: 'Copiado textual: lo que Dani escribió, la opción que eligió, o el texto del Doc. El mod lo busca' },
              fuente: { type: 'string', enum: ['dani', 'doc'], description: 'dani: lo escribió o eligió en una terminal. doc: está en la copia del Doc, y no lo firmaste vos' },
            },
            required: ['decision', 'cita', 'fuente'],
          },
        },
        pendientes_de_dani: { type: 'array', items: { type: 'string' }, description: 'Decisiones de Dani que faltan. Si hay alguna, el plan no se aprueba' },
        decidido_sin_preguntar: { type: 'array', items: { type: 'string' }, description: 'Lo que el plan resuelve y Dani no decidió: criterios técnicos, valores por defecto, casos que interpretaste. Una línea por cosa, en palabras simples. Lo lee en /canal. Ante la duda de si es técnico o de negocio, no va acá: preguntale' },
        archivos_extra: { type: 'array', items: { type: 'string' }, description: 'Archivos que autorizás y el plan no declaró: se suman a su lista, así el control no los marca como fuera del plan. Nombralos acá, no solo en la nota' },
        nota: { type: 'string', description: 'Aclaraciones técnicas para el worker' },
      },
      required: ['plan_id', 'decisiones_de_dani', 'pendientes_de_dani', 'decidido_sin_preguntar'],
    },
  },
]

// Sesiones que ya compararon sus reglas con las de la versión cargada: al recargarse el mod vuelve a cero
const alDia = new Set<string>()

/** Si cambió la plantilla del rol o la config del repo, arma las reglas de nuevo y las deja para mandar. */
async function actualizarReglas($: EngineInterface, s: Estado): Promise<Estado> {
  const id = await $.session.id()
  if (!s.rol || alDia.has(id)) return s
  alDia.add(id)
  const plantilla = await leer($, $.plugin.root + '/plantillas/' + s.rol + '.md')
  const md = await leer($, s.root + '/.claude/equipo.md')
  // Sin poder leerlas no se toca nada: mejor las que ya tiene que unas incompletas
  if (plantilla === null || (md === null && !s.prompt.includes('/.claude/equipo.md: no sabés'))) return s
  const prompt = armarPrompt(s.rol, plantilla, md === null ? null : parseEquipo(md), s.root)
  if (prompt === s.prompt) return s
  const nuevo = { ...s, prompt, inyectado: false }
  await guardar($, nuevo)
  return nuevo
}

async function activar($: EngineInterface, rol: Rol, mensaje: string, escritoPorDani: boolean) {
  const root = await repoRoot($)
  const md = await leer($, root + '/.claude/equipo.md')
  const equipo = md === null ? null : parseEquipo(md)
  const plantilla = (await leer($, $.plugin.root + '/plantillas/' + rol + '.md')) ?? 'Rol: ' + rol
  const estado: Estado = {
    rol,
    root,
    copias: equipo?.copias ?? VACIO.copias,
    proyecto: equipo?.proyecto ?? root.split('/').pop() ?? '',
    prompt: armarPrompt(rol, plantilla, equipo, root),
    // Las reglas viajan ya en el context de este comando (abajo): el prompt que manda el propio mod
    // con $.prompt.submit no pasa por su propio hook prompt.submit
    inyectado: true,
  }
  await guardar($, estado)
  await empezarAMedir($)
  await publicarRol($, rol)
  await publicarFicha($, rol, root)
  // La sesión que entra a un par en pausa entra en pausa
  const par = await buscarPar($, estado)
  const pausado = (await enPausa($, await $.session.id())) || (par.ok && (await enPausa($, par.sesion)))
  if (pausado) await ponerPausa($, await $.session.id(), true)
  mostrarEstado($, estado, pausado)
  if (escritoPorDani && mensaje.trim()) await anotarDichos($, estado, [mensaje])
  const texto = mensaje.trim() || (rol === 'orquestador'
    ? 'Arrancá como orquestador: hacé lo de «Al empezar la sesión» y decime cómo estamos.'
    : 'Arrancá como worker: leé la copia del plan y la última bitácora, y esperá el pedido del orquestador.')
  // Desde command.run no se puede mandar un prompt (esperaría al turno que el hook retiene):
  // va en un evento posterior y corre cuando la sesión queda libre. Tiene que ser lo último: si el hook
  // sigue esperando algo después de esto, el prompt sale antes de que termine el comando y se pierde
  $.clock.after(0, () => void $.prompt.submit({ text: texto, asUser: true }))
  return {
    text: ETIQUETA[rol] + ' activo en ' + estado.proyecto + (equipo ? '' : ' — ⚠ falta .claude/equipo.md en ' + root),
    context: [estado.prompt],
  }
}

// --- hooks ---------------------------------------------------------------

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    // Cada comando por separado: si uno choca (p. ej. un .claude/commands/orquestador.md del repo),
    // los demás se registran igual y el choque se avisa en vez de cortar todo el session.start
    for (const cmd of [
      { name: 'orquestador', description: 'Esta sesión es el orquestador: revisa lo del worker, mantiene los Docs y no toca el código', argumentHint: '<mensaje de Dani o informe del worker>' },
      { name: 'worker', description: 'Esta sesión es el worker: hace todo lo del repo, lee las copias de los Docs y nunca las edita', argumentHint: '<pedido del orquestador>' },
      { name: 'rol', description: 'Muestra el rol de esta sesión (normal, orquestador, worker o sin rol)', immediate: true },
      { name: 'sin-rol', description: 'Sesión con poderes: sin rol, sin bloqueos y sin el protocolo de flujo-work', immediate: true },
      { name: 'canal', description: 'Qué se dijeron el orquestador y el worker, qué se aprobó y qué se decidió sin preguntarte', argumentHint: '[todo]', immediate: true },
      { name: 'pausa', description: 'Frena al orquestador y al worker de este repo: sin mensajes, ediciones ni comandos hasta /seguir', immediate: true },
      { name: 'seguir', description: 'Levanta la /pausa y los hace seguir', argumentHint: '<mensaje opcional para los dos>', immediate: true },
    ]) {
      try {
        await $.command.register(cmd)
      } catch (err) {
        $.ui.log('orquestador-worker: /' + cmd.name + ' no se registró: ' + (err instanceof Error ? err.message : String(err)))
      }
    }
    for (const herramienta of HERRAMIENTAS) {
      try {
        await $.tool.register(herramienta)
      } catch (err) {
        $.ui.log('orquestador-worker: ' + herramienta.name + ' no se registró: ' + (err instanceof Error ? err.message : String(err)))
      }
    }
    $.clock.every(60_000, () => void vigilar($).catch(() => undefined))
    const s = await cargar($)
    if (s.rol) await publicarFicha($, s.rol, s.root)
    if (s.rol) mostrarEstado($, s, await enPausa($, await $.session.id()))
    else if (s.sinRol) $.ui.status(SIN_ROL)
    return started
  })

  on('command.run', { command: ['orquestador', 'worker'] }, async ($, e) => activar($, e.command as Rol, e.args, esDani(e.origin)))

  on('command.run', { command: 'canal' }, async ($, e) => {
    const s = await cargar($)
    const hora = (at: number) => new Date(at).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    return { text: verRegistro(await leerRegistro($, s.root || (await repoRoot($))), e.args.trim() === 'todo' ? 200 : 15, hora) }
  })

  on('command.run', { command: ['pausa', 'seguir'] }, async ($, e) => {
    const s = await cargar($)
    if (!s.rol) return { text: 'Esta sesión no es orquestador ni worker: corré /' + e.command + ' en una de las dos.' }
    if (e.command === 'seguir') {
      if (!esDani(e.origin)) return { text: 'La pausa la levanta Dani.' }
      if (e.args.trim()) await anotarDichos($, s, [e.args])
    }
    return pausar($, s, e.command === 'pausa', e.args.trim())
  })

  on('command.run', { command: ['rol', 'sin-rol'] }, async ($, e) => {
    const s = await cargar($)
    if (e.command === 'rol') {
      if (s.rol) return { text: ETIQUETA[s.rol] + ' en ' + s.proyecto + ' (copias en ' + s.root + '/' + s.copias + '/)' }
      return { text: s.sinRol ? SIN_ROL + ': sin protocolo ni bloqueos.' : 'Normal: corré /orquestador, /worker o /sin-rol.' }
    }
    await guardar($, { ...VACIO, sinRol: true })
    await publicarRol($, 'sin-rol')
    $.ui.status(SIN_ROL)
    return {
      text: SIN_ROL + ': sesión con poderes, sin bloqueos ni protocolo.',
      context: ['Dani corrió /sin-rol: esta sesión no tiene rol de orquestador/worker ni el protocolo de flujo-work (plan obligatorio, fases); trabajá directo. Siguen valiendo: nunca push y commits sin Co-Authored-By.'],
    }
  })

  // Las reglas del rol viajan como context de un prompt: cc-plugin-sec-default saltea prompt.compose
  // en los mods de tier user, así que no pueden ir en el prompt de sistema. /orquestador y /worker
  // las mandan en el context del comando; después de una compactación (el resumen las borra) vuelven
  // con lo primero que pase: un prompt, acá, o el resultado de una herramienta, más abajo. Un mensaje que
  // llega con la sesión trabajando no alcanza: entra al turno en curso y no siempre trae el context.
  on('prompt.submit', async ($, e, next) => {
    const s = await actualizarReglas($, await cargar($))
    if (!s.rol || e.command) return next(e)
    if (esDani(e.origin)) await anotarDichos($, s, [e.text])
    mostrarEstado($, s, await enPausa($, await $.session.id()))
    // Mide siempre, también la primera vez: el máximo tiene que quedar anotado
    const cayo = await huboCompactacion($)
    if (s.inyectado && !cayo) return next(e)
    const r = await next({ ...e, context: [...(e.context ?? []), s.prompt] })
    // Si el prompt no salió, las reglas tampoco: quedan para el próximo
    if (s.inyectado === !!r.drop) await guardar($, { ...(await cargar($)), inyectado: !r.drop })
    return r
  })

  // Va primero. En pausa no corre nada que escriba, mande o ejecute, tampoco desde un subagente;
  // después, los límites de cada rol
  on('tool.call', async ($, e, next) => {
    const s = await cargar($)
    if (!s.rol) return next(e)
    if (!permitidaEnPausa(e.tool) && (await enPausa($, await $.session.id()))) {
      mostrarEstado($, s, true)
      return { deny: 'orquestador-worker: Dani puso /pausa. No busques otra forma: terminá el turno y esperá a que corra /seguir.' }
    }
    const motivo = bloqueo(s.rol, e as unknown as Llamada, s.root, await $.session.cwd(), s.copias, (await $.env.get('HOME')) ?? '')
    if (motivo) return { deny: motivo }
    if (e.tool === 'Bash') {
      const malo = await scriptProhibido(String((e as unknown as Llamada).command ?? ''), await $.session.cwd(), (await $.env.get('HOME')) ?? '', p => leer($, p))
      if (malo) return { deny: 'orquestador-worker: ' + malo }
    }
    const r = await next(e)
    // Un subagente tiene su propio contexto, y un rechazo no puede llevar las reglas: van con la próxima
    if (e.agentId || r.deny) return r
    // Se lee de nuevo: el rol pudo cambiar mientras corría la herramienta
    const ahora = await actualizarReglas($, await cargar($))
    const cayo = await huboCompactacion($)
    if (!ahora.rol || (ahora.inyectado && !cayo)) return r
    if (!ahora.inyectado) await guardar($, { ...ahora, inyectado: true })
    return { ...r, context: [...(r.context ?? []), ahora.prompt] }
  })

  // UI: el worker pasa la skill antes de dibujar y el orquestador abre las capturas antes de seguir
  on('tool.call', { tool: ['Bash', 'Edit', 'Write', 'Skill', 'Read', 'AskUserQuestion', ENVIAR, APROBAR] }, async ($, e, next) => {
    const s = await cargar($)
    if (!s.rol) return next(e)
    const l = e as unknown as Llamada & { skill?: string }
    const yo = await $.session.id()
    if (s.rol === 'worker') {
      if (await faltaSkill($, s, l)) return { deny: 'orquestador-worker: ' + FALTA_SKILL }
      const r = await next(e)
      if (l.tool === 'Skill' && esSkillUI(l.skill) && !r.deny && !r.isError) {
        await $.store.set(claveSkill(yo), [...new Set([...(await lista($, claveSkill(yo))), ...pasosDe(await leerPermiso($, yo))])])
      }
      return r
    }
    const faltan = [ENVIAR, APROBAR, 'AskUserQuestion'].includes(l.tool) ? await lista($, claveCapturas(yo)) : []
    if (faltan.length) return { deny: 'orquestador-worker: el último informe toca UI y no abriste sus capturas. Miralas con Read y fijate si quedaron bien: ' + faltan.join(', ') }
    const r = await next(e)
    // Aunque falle: una captura que ya no está no puede dejarlo trabado
    if (l.tool === 'Read' && !r.deny) {
      const quedan = await lista($, claveCapturas(yo))
      if (quedan.includes(String(l.file_path))) await $.store.set(claveCapturas(yo), quedan.filter(c => c !== l.file_path))
    }
    return r
  })

  // Las respuestas de Dani a las preguntas también son sus palabras
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const r = await next(e)
    const s = await cargar($)
    if (s.rol && !r.deny && !r.isError) await anotarDichos($, s, respuestasDe(r.result))
    return r
  })

  on('tool.call', { tool: [ENVIAR, APROBAR] }, async ($, e) => {
    const s = await cargar($)
    if (!s.rol) return { deny: 'orquestador-worker: esta sesión no tiene rol; el canal es para /orquestador y /worker.' }
    if (e.agentId) return { deny: 'orquestador-worker: el canal lo usa la sesión principal, no un subagente. Devolvé tu resultado.' }
    return e.tool === ENVIAR ? enviar($, s, e as unknown as Mensaje) : aprobar($, s, e as unknown as Aprobacion)
  })

  // Con orquestador conectado el plan va por el canal: el modo plan nativo esperaría a Dani en esta terminal
  on('tool.call', { tool: 'EnterPlanMode' }, async ($, e, next) => {
    const s = await cargar($)
    if (s.rol !== 'worker' || !(await buscarPar($, s)).ok) return next(e)
    return { deny: 'orquestador-worker: no entres en modo plan. Investigá sin editar y mandá el plan con ' + ENVIAR + ' (tipo plan): lo aprueba el orquestador.' }
  })
}

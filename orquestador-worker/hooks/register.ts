import type { EngineInterface, Register } from 'claude-code'

// Dos sesiones sobre el mismo repo (el método de Dani):
//   /orquestador: lee, revisa, mantiene los Google Docs del plan y baja sus copias; no toca código ni git
//   /worker:      hace todo lo del repo; lee las copias de los Docs y nunca las edita (ni los Docs)
// La config de cada repo vive en <repo>/.claude/equipo.md (frontmatter + texto libre).
// El rol se publica en ~/.claude/state/orquestador-worker/<sesión> para que flujo-work lo lea.

export type Rol = 'orquestador' | 'worker'

export type Equipo = { proyecto: string; copias: string; ramaBase: string; texto: string }

const ETIQUETA: Record<Rol, string> = { orquestador: '🎼 Orquestador', worker: '🔧 Worker' }

// Las tools de Google que escriben: solo el orquestador las usa
const GOOGLE_ESCRIBE = /^mcp__.*Google_(?:Docs|Drive|Sheets)__(?:update_doc|create_file|update_file|copy_file|trash_file|share_file|batch_update|update_values|append_values)$/

// Archivos de Claude fuera del repo (plan de modo plan, memorias): siempre editables
const CLAUDE_PROPIO = /\/\.claude\/(?:plans|projects)\//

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
  return path.startsWith(d)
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

const DESTINO = String.raw`[^\s;&|<>()]+`

/**
 * Archivos que un comando Bash escribiría o borraría: redirecciones, `tee`, `sed -i`/`perl -i`, `dd of=`,
 * `truncate`, y todos los operandos de `cp`, `mv`, `rm`, `touch`, `mkdir`, `ln`. Best effort.
 */
export function escriturasBash(comando: string): string[] {
  const plano = comando
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, '<<$2$3')
    .replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""')
  const destinos: string[] = []
  for (const m of plano.matchAll(new RegExp(String.raw`(?:^|[^<>])[&\d]?>>?(?!&)\s*(` + DESTINO + ')', 'g'))) destinos.push(m[1]!)
  for (const m of plano.matchAll(new RegExp(String.raw`\btee\s+(?:-\S+\s+)*(` + DESTINO + ')', 'g'))) destinos.push(m[1]!)
  for (const m of plano.matchAll(new RegExp(String.raw`\bdd\b[^;&|\n]*\bof=(` + DESTINO + ')', 'g'))) destinos.push(m[1]!)
  for (const segmento of plano.split(/[;&|\n]+/)) {
    const t = segmento.trim().split(/\s+/).filter(x => x !== 'sudo' && x !== '')
    const cmd = t[0]
    const args = t.slice(1)
    const enLugar = (cmd === 'sed' || cmd === 'perl') && args.some(x => /^-[^-]*i/.test(x) || x.startsWith('--in-place'))
    if ((enLugar || cmd === 'truncate') && args.length) destinos.push(args[args.length - 1]!)
    if (cmd && ['cp', 'mv', 'rm', 'touch', 'mkdir', 'ln', 'rmdir'].includes(cmd)) {
      // cp solo escribe el destino; los demás tocan todos sus operandos
      const ops = args.filter(x => !x.startsWith('-') && x !== '""')
      if (cmd === 'cp' || cmd === 'ln') { if (ops.length) destinos.push(ops[ops.length - 1]!) }
      else destinos.push(...ops)
    }
  }
  return destinos
}

export type Llamada = { tool: string; file_path?: string; notebook_path?: string; command?: string }

/** El motivo del bloqueo, o undefined si el rol puede hacer la llamada. */
export function bloqueo(rol: Rol, e: Llamada, root: string, cwd: string, copias: string): string | undefined {
  const absoluto = (p: string) => (p.startsWith('/') ? p : cwd.replace(/\/+$/, '') + '/' + p)
  const carpeta = root + '/' + copias + '/'
  if (e.tool === 'Edit' || e.tool === 'Write' || e.tool === 'NotebookEdit') {
    const path = absoluto(String(e.file_path ?? e.notebook_path ?? ''))
    if (edicionPermitida(rol, path, root, copias)) return undefined
    return rol === 'orquestador'
      ? 'orquestador-worker: el orquestador no edita el repo, solo las copias de los Docs en ' + carpeta + '. Pasale el cambio al worker con «Pegale esto:».'
      : 'orquestador-worker: el worker no edita las copias de los Docs (' + carpeta + '): las baja el orquestador. Poné en tu informe qué habría que corregir.'
  }
  if (e.tool === 'Bash') {
    const comando = String(e.command ?? '')
    if (rol === 'orquestador' && gitQueEscribe(comando)) {
      return 'orquestador-worker: el orquestador no cambia ramas, índice ni historia (git solo para leer: log, diff, show, status, fetch). Eso lo hace el worker.'
    }
    for (const destino of escriturasBash(comando)) {
      const abs = absoluto(destino)
      if (/^\/(?:tmp|dev)\//.test(abs)) continue
      if (!edicionPermitida(rol, abs, root, copias)) {
        return rol === 'orquestador'
          ? 'orquestador-worker: el orquestador solo escribe en ' + carpeta + ' (este comando escribe ' + destino + ').'
          : 'orquestador-worker: el worker no escribe en ' + carpeta + ' (este comando escribe ' + destino + ').'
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

type Estado = { rol: Rol | null; root: string; copias: string; proyecto: string; prompt: string }
const VACIO: Estado = { rol: null, root: '', copias: 'auditoria/docs_google', proyecto: '', prompt: '' }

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

/** Marca leída por flujo-work: el orquestador no pasa por el protocolo de fases. */
async function publicarRol($: EngineInterface, rol: Rol | null) {
  const home = (await $.env.get('HOME')) ?? ''
  if (!home) return
  const path = home + '/.claude/state/orquestador-worker/' + (await $.session.id())
  try {
    await $.fs.write(path, rol ?? '')
  } catch {
    // sin marca, flujo-work trata la sesión como siempre
  }
}

async function activar($: EngineInterface, rol: Rol, mensaje: string) {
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
  }
  await guardar($, estado)
  await publicarRol($, rol)
  $.ui.status(ETIQUETA[rol] + ' · ' + estado.proyecto)
  const texto = mensaje.trim() || (rol === 'orquestador'
    ? 'Arrancá como orquestador: hacé lo de «Al empezar la sesión» y decime cómo estamos.'
    : 'Arrancá como worker: leé la copia del plan y la última bitácora, y esperá mi pedido.')
  // Desde command.run no se puede mandar un prompt (esperaría al turno que el hook retiene):
  // va en un evento posterior y corre cuando la sesión queda libre
  $.clock.after(0, () => void $.prompt.submit({ text: texto, asUser: true }))
  return {
    text: ETIQUETA[rol] + ' activo en ' + estado.proyecto + (equipo ? '' : ' — ⚠ falta .claude/equipo.md en ' + root),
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
      { name: 'rol', description: 'Muestra el rol de esta sesión (orquestador o worker)', immediate: true },
      { name: 'sin-rol', description: 'Saca el rol de esta sesión y sus bloqueos', immediate: true },
    ]) {
      try {
        await $.command.register(cmd)
      } catch (err) {
        $.ui.log('orquestador-worker: /' + cmd.name + ' no se registró: ' + (err instanceof Error ? err.message : String(err)))
      }
    }
    const s = await cargar($)
    if (s.rol) $.ui.status(ETIQUETA[s.rol] + ' · ' + s.proyecto)
    return started
  })

  on('command.run', { command: ['orquestador', 'worker'] }, async ($, e) => activar($, e.command as Rol, e.args))

  on('command.run', { command: ['rol', 'sin-rol'] }, async ($, e) => {
    const s = await cargar($)
    if (e.command === 'rol') {
      return { text: s.rol ? ETIQUETA[s.rol] + ' en ' + s.proyecto + ' (copias en ' + s.root + '/' + s.copias + '/)' : 'Sin rol: corré /orquestador o /worker.' }
    }
    await guardar($, VACIO)
    await publicarRol($, null)
    $.ui.status(undefined)
    return { text: 'Rol quitado: la sesión vuelve a ser normal.', context: ['Dani quitó el rol de orquestador/worker de esta sesión: ya no aplican esas reglas.'] }
  })

  // Las reglas del rol viajan en el prompt de sistema: sobreviven a /compact
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const s = await cargar($)
    if (!s.rol) return composed
    return { sections: [...composed.sections, { id: 'orquestador-worker:rol', text: s.prompt, scope: 'session' as const }] }
  })

  on('tool.call', async ($, e, next) => {
    const s = await cargar($)
    if (!s.rol) return next(e)
    const motivo = bloqueo(s.rol, e as unknown as Llamada, s.root, await $.session.cwd(), s.copias)
    return motivo ? { deny: motivo } : next(e)
  })
}

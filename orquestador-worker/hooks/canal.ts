// El canal entre el orquestador y el worker de un mismo repo: qué se mandan, a quién y qué queda habilitado.
// Todo helper puro; el que toca disco y sesiones es register.ts.
//
// En ~/.claude/state/orquestador-worker/canal/:
//   <sesión>.ficha.json    rol y repo de cada sesión con rol (para encontrar a la otra)
//   <sesión>.permiso.json  estado del plan de un worker; lo lee flujo-work para habilitar la edición. Suma
//                          los archivos declarados, dónde estaba cada rama al mandar el plan y, si se sumó
//                          algo con el plan ya aprobado, el agregado; y los archivos que habilitó una corrección
//   <sesión>.pausa.json    si Dani pausó el par con /pausa

import { entradasAmplias, type Decision } from './controles.ts'

export type RolCanal = 'orquestador' | 'worker'
export type Ficha = { sesion: string; rol: RolCanal; root: string; comun: string }
export type Permiso = {
  estado: 'pendiente' | 'aprobado' | 'revocado'
  plan: string
  at: number
  paso?: string
  archivos?: string[]
  ramas?: Record<string, string>
  /** Algo que se sumó con el plan ya aprobado. `plan` vacío: el worker todavía no mandó el suyo */
  // `correccion`: se suma a la corrección abierta y no al plan aprobado, que puede ser de otro paso
  agregado?: { plan: string; archivos: string[]; correccion?: true }
  /** Archivos sueltos que habilitó una corrección de un paso ya aprobado, hasta el informe de ese paso */
  correccion?: { paso: string; archivos: string[]; ramas: Record<string, string> }
}

/** Lo que vale para un worker que todavía no mandó nada. `at` en 0: no le gana a un /plan-ok de Dani */
export const SIN_PERMISO: Permiso = { estado: 'revocado', plan: '', at: 0 }

export const TIPOS: Record<RolCanal, readonly string[]> = {
  orquestador: ['pedido', 'siguiente', 'agregado', 'correccion', 'respuesta'],
  worker: ['plan', 'informe', 'pregunta', 'avance'],
}

/** Los que llevan lo que pidió Dani, textual y comprobado. */
export const llevaPedido = (tipo: string): boolean => ['pedido', 'siguiente', 'agregado'].includes(tipo)

export const otroRol = (rol: RolCanal): RolCanal => (rol === 'worker' ? 'orquestador' : 'worker')

/** Un JSON por línea; lo que no parsea se ignora. */
export function parseLineas<T>(texto: string): T[] {
  return texto.split('\n').flatMap(l => {
    try {
      return l.trim() ? [JSON.parse(l) as T] : []
    } catch {
      return []
    }
  })
}

export type Par = { ok: true; sesion: string } | { ok: false; motivo: string }

/**
 * La otra sesión del par: rol opuesto, viva y en la misma carpeta. Si en la carpeta no hay ninguna,
 * vale la única que haya en otro worktree del mismo repo. Con más de una candidata no se adivina.
 */
export function elegirPar(yo: Ficha, fichas: readonly Ficha[], vivas: ReadonlySet<string>): Par {
  const rol = otroRol(yo.rol)
  const posibles = fichas.filter(f => f.rol === rol && f.sesion !== yo.sesion && vivas.has(f.sesion))
  const misma = posibles.filter(f => f.root === yo.root)
  const lista = misma.length ? misma : posibles.filter(f => yo.comun !== '' && f.comun === yo.comun)
  if (lista.length === 1) return { ok: true, sesion: lista[0]!.sesion }
  if (lista.length === 0) return { ok: false, motivo: 'no hay ningún ' + rol + ' conectado en ' + yo.root + '. Pedile a Dani que corra /' + rol + ' en la otra terminal (también después de un /clear).' }
  return { ok: false, motivo: 'hay ' + lista.length + ' sesiones con rol ' + rol + ' para este repo y no sé cuál es la tuya. Pedile a Dani que cierre la que sobra o corra /sin-rol en ella.' }
}

export type Mensaje = { tipo: string; paso: string; texto: string; palabras_de_dani?: string; archivos?: string[]; puntos?: string[]; capturas?: string[] }

/** Por qué no se puede mandar, o undefined. */
export function mensajeInvalido(rol: RolCanal, m: Mensaje): string | undefined {
  if (!TIPOS[rol].includes(m.tipo)) return 'el ' + rol + ' manda ' + TIPOS[rol].join(', ') + '; «' + m.tipo + '» no.'
  if (!m.paso?.trim() || !m.texto?.trim()) return 'faltan paso o texto.'
  if (llevaPedido(m.tipo) && !m.palabras_de_dani?.trim()) return 'un ' + m.tipo + ' lleva en palabras_de_dani lo que pidió Dani, textual, para que el worker lo compare con tu traducción.'
  if (m.tipo === 'correccion' && !(Array.isArray(m.puntos) && m.puntos.some(p => typeof p === 'string' && p.trim()))) {
    return 'una correccion lleva en puntos el nombre corto de cada cosa que corregís; si repetís un punto, con el mismo nombre. Si no ves ese campo, volvé a cargar el esquema con ToolSearch.'
  }
  if (m.tipo === 'correccion' && m.archivos !== undefined) {
    if (!Array.isArray(m.archivos) || !m.archivos.every(a => typeof a === 'string')) return 'archivos es una lista de rutas.'
    const mal = archivosDeCorreccion(m).filter(a => /[*?]|\/$|^[/~]|(?:^|\/)\.\.(?:\/|$)/.test(a))
    if (mal.length) return 'en una correccion van archivos exactos, desde la raíz del repo, sin carpetas ni comodines. No sirven: ' + mal.join(', ') + '.'
  }
  if (m.capturas !== undefined && !(Array.isArray(m.capturas) && m.capturas.every(c => typeof c === 'string' && /^\/.+\.(?:png|jpe?g|webp)$/i.test(c)))) return 'capturas es una lista de imágenes, con la ruta completa.'
  if (m.tipo === 'plan' && !(Array.isArray(m.archivos) && m.archivos.every(a => typeof a === 'string'))) {
    return 'un plan lleva en archivos la lista de lo que vas a crear, cambiar o borrar ([] si no toca ninguno). Si no ves ese campo, volvé a cargar el esquema con ToolSearch.'
  }
  return undefined
}

/** La primera línea es lo único que se ve en la otra terminal sin expandir. */
export function armarMensaje(rol: RolCanal, m: Mensaje, planId?: string, control?: string, esAgregado = false): string {
  const partes = ['[' + rol + ' → ' + otroRol(rol) + '] ' + m.tipo.toUpperCase() + (esAgregado ? ' DEL AGREGADO' : '') + ' · ' + m.paso.trim()]
  if (m.tipo === 'respuesta' && m.palabras_de_dani?.trim()) partes.push('Lo que contestó Dani en la terminal del orquestador, textual (el mod comprobó que lo escribió o lo eligió él):\n«' + m.palabras_de_dani.trim() + '»')
  if (llevaPedido(m.tipo)) partes.push('Lo que pidió Dani, textual:\n«' + m.palabras_de_dani!.trim() + '»')
  if (control) partes.push(control)
  partes.push(m.texto.trim())
  if (m.tipo === 'plan') {
    partes.push('Archivos declarados: ' + (m.archivos!.join(', ') || 'ninguno'))
    const amplias = entradasAmplias(m.archivos!)
    if (amplias.length) partes.push('CONTROL DEL MOD: ⚠ declara carpetas o comodines enteros: ' + amplias.join(', ') + '. Ahí no se puede controlar qué estaba previsto. Pedile los archivos concretos, salvo que sea código generado o un cambio que de verdad los toca a todos.')
  }
  const paraCorregir = m.tipo === 'correccion' ? archivosDeCorreccion(m) : []
  if (paraCorregir.length) partes.push('Para esta corrección ya podés editar, sin mandar otro plan: ' + paraCorregir.join(', ') + '. Solo para corregir estos puntos: si hace falta otro archivo o cambia lo que el usuario ve o puede hacer, preguntá antes. Al terminar mandá el informe de ' + m.paso.trim() + ': ahí se cierra.')
  if (m.tipo === 'agregado') partes.push('Lo que ya tenés aprobado de este paso sigue habilitado: seguí con eso. Para este agregado mandá un plan aparte, con los archivos que suma, y no lo empieces hasta que lo apruebe.')
  if (m.tipo === 'siguiente') partes.push('Queda en cola: lo que tenés en marcha sigue habilitado, terminalo primero. Cuando mandes su informe, empezá este por su plan. Si no tenés nada en marcha, empezalo ahora.')
  if (m.tipo === 'avance') partes.push('Es solo un aviso: el worker sigue trabajando y no espera respuesta. Si a Dani le sirve, mostráselo.')
  if (planId) partes.push('plan_id: ' + planId + (esAgregado
    ? ' (lo ya aprobado del paso sigue habilitado; el agregado espera a que lo apruebes con aprobar_plan)'
    : ' (la edición del worker sigue bloqueada hasta que lo apruebes con aprobar_plan)'))
  return partes.join('\n\n')
}

/** Por qué no se puede sumar un agregado, o undefined. */
export function agregadoInvalido(paso: string, permiso: Permiso | null): string | undefined {
  const conPlan = permiso?.estado === 'aprobado' && permiso.paso === paso.trim()
  if (!permiso || (!conPlan && permiso.correccion?.paso !== paso.trim())) return 'un agregado se suma a un paso con el plan aprobado o con una corrección abierta, y el worker no tiene nada de eso en ' + paso.trim() + '. Mandalo como pedido.'
  if (permiso.agregado?.plan) return 'el worker ya mandó el plan de otro agregado (' + permiso.agregado.plan + '): aprobalo o corregilo antes de sumar el siguiente.'
  return undefined
}

/** Los archivos que nombra una corrección, limpios. */
export function archivosDeCorreccion(m: Pick<Mensaje, 'archivos'>): string[] {
  return [...new Set((m.archivos ?? []).map(a => a.trim().replace(/^(?:\.\/)+/, '')).filter(Boolean))]
}

/**
 * El permiso del worker con los archivos de una corrección. Si ese paso es el que tiene aprobado, se suman a
 * su lista; si no (ya pasó a otro, o volvió a planear), quedan aparte y el resto sigue como estaba.
 */
export function habilitarCorreccion(p: Permiso | null, paso: string, archivos: readonly string[], ramas: Record<string, string>): Permiso {
  const base = p ?? SIN_PERMISO
  if (base.estado === 'aprobado' && base.paso === paso) return { ...base, archivos: sumarArchivos(base, archivos) }
  const previa = base.correccion?.paso === paso ? base.correccion : undefined
  return { ...base, correccion: { paso, archivos: sumarArchivos(previa ?? {}, archivos), ramas: previa?.ramas ?? ramas } }
}

/** Con qué se compara el informe de un paso corregido: lo que habilitó la corrección, más su plan si es el mismo paso. */
export function conCorreccion(p: Permiso): Permiso {
  const c = p.correccion!
  return p.estado === 'aprobado' && p.paso === c.paso
    ? { ...p, archivos: sumarArchivos(p, c.archivos) }
    : { ...p, archivos: c.archivos, ramas: c.ramas }
}

/** El permiso con más archivos declarados, sin repetir. */
export function sumarArchivos(permiso: Partial<Permiso>, nuevos: readonly string[]): string[] {
  return [...new Set([...(permiso.archivos ?? []), ...nuevos.map(a => a.trim()).filter(Boolean)])]
}

export type Aprobacion = { archivos_extra?: readonly string[]; plan_id: string; decisiones_de_dani: readonly Decision[]; pendientes_de_dani: readonly string[]; decidido_sin_preguntar: readonly string[] }

/** Por qué no se puede aprobar, o undefined. */
export function aprobacionInvalida(a: Aprobacion, permiso: Permiso | null): string | undefined {
  if (!Array.isArray(a.pendientes_de_dani) || !Array.isArray(a.decisiones_de_dani)) {
    return 'decisiones_de_dani y pendientes_de_dani son listas ([] si no hay). Si el esquema que tenés dice otra cosa, volvé a cargarlo con ToolSearch.'
  }
  if (!Array.isArray(a.decidido_sin_preguntar)) return 'falta decidido_sin_preguntar: lo que resolviste vos sin consultarle a Dani ([] si nada). Lo ve en /canal. Si no ves ese campo, volvé a cargar el esquema con ToolSearch.'
  if (a.decisiones_de_dani.some(d => !d?.decision?.trim() || !d?.cita?.trim())) return 'cada decisión lleva decision, cita y fuente.'
  if (a.pendientes_de_dani.length) return 'quedan decisiones de Dani sin tomar: ' + a.pendientes_de_dani.join(' | ') + '. Preguntáselas y aprobá cuando conteste.'
  if (a.archivos_extra !== undefined && !(Array.isArray(a.archivos_extra) && a.archivos_extra.every(x => typeof x === 'string'))) return 'archivos_extra es una lista de rutas.'
  if (permiso?.agregado?.plan === a.plan_id && a.plan_id) return undefined
  if (!permiso || permiso.estado === 'revocado') return 'el worker no tiene un plan esperando aprobación.'
  const ultimo = permiso.agregado?.plan || permiso.plan
  if (permiso.plan !== a.plan_id) return 'ese plan no es el último que mandó el worker (el último es ' + ultimo + '). Revisá ese.'
  if (permiso.estado === 'aprobado') return 'ese plan ya estaba aprobado.'
  return undefined
}

// --- servidores: los agentes solo leen -----------------------------------

const INICIO = String.raw`(?:^\s*|[;&|({\n]\s*|\b(?:sudo|env|command|nohup|setsid|exec|do|then|else|if|while|until|nice(?:\s+-n\s*\S+)?|timeout\s+(?:-\S+\s+)*\S+)\s+)(?:\w+=(?:"[^"]*"|'[^']*'|[^\s"'();&|])*[ \t]+)*`
const VERBO_REMOTO = new RegExp(
  INICIO + '(?:' + [
    String.raw`(?:rm|mv|cp|tee|touch|mkdir|rmdir|ln|chmod|chown|truncate|dd|kill|pkill|killall|reboot|shutdown|certbot|a2ensite|a2dissite|a2enmod)\b`,
    String.raw`(?:sed|perl)\s+(?:-\S+\s+)*-[a-zA-Z]*i`,
    String.raw`systemctl\s+(?:-\S+\s+)*(?:start|stop|restart|reload|enable|disable|mask|unmask|daemon-reload|edit)\b`,
    String.raw`service\s+\S+\s+(?:start|stop|restart|reload)\b`,
    String.raw`apache(?:2)?ctl\s+(?:-k\s+)?(?:start|stop|restart|graceful)`,
    String.raw`docker(?:-compose|\s+compose)?\s+(?:-\S+\s+\S+\s+)*(?:up|down|start|stop|restart|rm|rmi|build|pull|push|run|kill|prune|system\s+prune|volume\s+rm)\b`,
    String.raw`pm2\s+(?:start|stop|restart|reload|delete|save|kill|startup)\b`,
    String.raw`git\s+(?:-C\s+\S+\s+)?(?:pull|checkout|switch|reset|merge|rebase|stash|clean|commit|push|restore)\b`,
    String.raw`(?:apt|apt-get|yum|dnf|snap)\s+(?:-\S+\s+)*(?:install|remove|upgrade|update|purge|autoremove)\b`,
    String.raw`(?:npm|pnpm|yarn)\s+(?:install|ci|i|run|update)\b`,
    String.raw`(?:pip3?|uv\s+pip)\s+(?:install|uninstall)\b`,
    String.raw`alembic\s+(?:\S+\s+)*(?:upgrade|downgrade|stamp)\b`,
    String.raw`crontab\s+(?:-[er]\b|[^-\s])`,
  ].join('|') + ')',
)

// Un script de Python o SQL no es shell: ahí «>» compara. Se mira si escribe en la base, en el disco o corre comandos
const INTERPRETE = /\b(?:python[\d.]*|psql)\b/
const SCRIPT_ESCRIBE = new RegExp([
  String.raw`\b(?:insert\s+into|delete\s+from|merge\s+into|truncate\s+(?:table\s+)?[\w".]+\s*(?:;|["']|,|cascade|restart)|(?:drop|alter|create)\s+(?:or\s+replace\s+|temp\w*\s+|unique\s+|materialized\s+)*(?:table|index|view|schema|database|role|user|sequence|type|function|procedure|trigger|extension|policy)\b|(?:grant|revoke)\s+[\w, ]+\s+(?:on|to|from)\b|update\s+[\w".{}$]+\s+(?:as\s+\w+\s+|\w+\s+)?set\b|copy\s+[\w".]+[^;]*\bfrom\b)`,
  String.raw`\b(?:read_only|default_transaction_read_only)\s*=\s*(?:off|false)\b`,
  String.raw`\b(?:subprocess|shutil)\b|\bos\.(?:system|popen|exec\w*|spawn\w*|kill|remove|unlink|rename|replace|rmdir|mkdir|makedirs|chmod|chown|truncate)\b`,
  String.raw`(?<!std(?:out|err))\.(?:write|writelines|write_text|write_bytes|unlink|rmdir|mkdir|touch|rename|commit)\s*\(`,
  String.raw`\bopen\([^)\n]*,\s*(?:mode\s*=\s*)?["'][rbt]*[wax+]`,
  String.raw`\b(?:requests|httpx|session|client)\.(?:post|put|patch|delete)\s*\(`,
  String.raw`\bpg_(?:terminate|cancel)_backend\b|\bsetval\s*\(|\bchild_process\b|\b(?:writeFile|appendFile|unlink|rm|mkdir|rename)Sync\s*\(`,
].join('|'), 'i')

const HEREDOC_REMOTO = /([^\n]*)<<-?\s*(['"]?)(\w+)\2([^\n]*)\n([\s\S]*?)\n[ \t]*\3[ \t]*(?=\n|$)/g
// Comentarios de una línea entera: cuentan lo que hace el script, no lo hacen
const sinComentarios = (t: string) => t.replace(/^[ \t]*(?:#|--\s).*$/gm, '')

/** Lo primero que cambia algo en un texto que corre en el servidor, o undefined si solo lee. */
export function loQueEscribe(texto: string, script = false): string | undefined {
  const codigo = sinComentarios(texto)
  if (script || INTERPRETE.test(codigo)) {
    const m = SCRIPT_ESCRIBE.exec(codigo)
    if (m) return m[0].trim()
  }
  if (script) return undefined
  // El cuerpo de un heredoc de Python o SQL ya se miró arriba: ahí «>» compara
  const shell = codigo
    .replace(HEREDOC_REMOTO, (todo: string, antes: string, _c: string, _m: string, resto: string) => (INTERPRETE.test(antes) ? antes + resto : todo))
    .replace(/\d?>>?\s*(?:\/dev\/null|&\d)/g, '')
  const verbo = VERBO_REMOTO.exec(shell)
  if (verbo) return verbo[0].replace(/^[\s;&|({]+/, '').trim()
  const redir = />[^\n]{0,40}/.exec(shell.replace(/"(?:[^"\\]|\\.)*"|'[^']*'|\[\[[^\n]*?\]\]|\(\([^\n]*?\)\)/g, ''))
  return redir?.[0].trim()
}

type Remoto = { texto: string; script?: boolean }

/** Lo que `ssh` corre del otro lado: lo que va entre comillas o en un heredoc; sin comillas, hasta el fin del comando. */
function remotos(comando: string): Remoto[] {
  const salida: Remoto[] = []
  for (const m of comando.matchAll(new RegExp(INICIO + String.raw`ssh\s+`, 'g'))) {
    const resto = comando.slice(m.index! + m[0].length)
    const linea = /^(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^;&|\n"'])*/.exec(resto)![0]
    const marca = /<<-?\s*(['"]?)(\w+)\1/.exec(resto.split('\n', 1)[0]!)
    if (marca) {
      // El heredoc termina en su marca: lo que sigue corre en esta máquina
      const cuerpo = resto.slice(resto.indexOf('\n') + 1)
      const fin = new RegExp('^[ \\t]*' + marca[2] + '[ \\t]*$', 'm').exec(cuerpo)
      salida.push({ texto: fin ? cuerpo.slice(0, fin.index) : cuerpo, script: INTERPRETE.test(resto.slice(0, marca.index)) })
    }
    const comillas = [...linea.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map(q => q[1]?.replace(/\\(["\\$`])/g, '$1') ?? q[2] ?? '')
    if (comillas.length) salida.push(...comillas.map(texto => ({ texto })))
    else {
      // host = primera palabra que no es opción (ni el valor de una)
      const t = linea.trim().split(/\s+/)
      let i = 0
      while (i < t.length && t[i]!.startsWith('-')) i += /^-[bcDEeFIiJLlmOopQRSWw]$/.test(t[i]!) ? 2 : 1
      // Sin comillas, una redirección es de esta máquina
      salida.push({ texto: t.slice(i + 1).join(' ').replace(/\d?>>?\s*\S*/g, '') })
    }
  }
  return salida
}

/**
 * Un comando que cambia algo en un servidor (ssh que escribe, scp o rsync hacia afuera, aws que no es
 * consulta). Best effort: la regla completa está en las plantillas.
 */
export function tocaServidor(comando: string): boolean {
  for (const r of remotos(comando)) {
    if (loQueEscribe(r.texto, r.script)) return true
  }
  const plano = comando.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, '')
  for (const m of plano.matchAll(new RegExp(INICIO + String.raw`(?:scp|rsync)\s+([^;&|\n]+)`, 'g'))) {
    const destino = m[1]!.replace(/\d?>>?\s*\S+/g, '').trim().split(/\s+/).pop() ?? ''
    if (/^["']?[^/\s]+:/.test(destino)) return true
  }
  for (const m of plano.matchAll(new RegExp(INICIO + String.raw`aws\s+([^;&|\n]+)`, 'g'))) {
    const t = m[1]!.trim().split(/\s+/)
    const palabras: string[] = []
    for (let i = 0; i < t.length && palabras.length < 2; i++) {
      if (/^--(?:profile|region|output|query|endpoint-url)$/.test(t[i]!)) i++
      else if (!t[i]!.startsWith('-')) palabras.push(t[i]!)
    }
    if (palabras[1] && !/^(?:describe|get|list|ls|head|wait|filter|lookup|help|tail)/.test(palabras[1])) return true
  }
  return false
}

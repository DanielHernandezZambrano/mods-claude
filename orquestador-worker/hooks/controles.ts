// Salvaguardas que no dependen de que el modelo obedezca: las citas de Dani se comparan con lo que
// escribió, y lo que tocó el worker se compara con lo que declaró en el plan. Helpers puros.

// --- citas ---------------------------------------------------------------

/** Sin mayúsculas, acentos, comillas ni puntuación: lo que queda para comparar una cita. */
export function normalizar(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}%$]+/gu, ' ').trim()
}

// Un prompt puede traer una credencial: esa línea no se guarda
const SECRETO = /(?:contrase|passw|clave|token|secret|api.?key)\S*\s*(?:[:=]|es\b)/i
const MAX_DICHOS = 300

/** Suma lo que dijo Dani a la lista, sin líneas con credenciales y con tope. */
export function sumarDicho(dichos: readonly string[], texto: string): string[] {
  const limpio = texto.split('\n').filter(l => !SECRETO.test(l)).join('\n').trim().slice(0, 4000)
  return limpio ? [...dichos.slice(-(MAX_DICHOS - 1)), limpio] : [...dichos]
}

// La marca de opción recomendada no es parte de lo que eligió Dani
const sinMarca = (t: string) => t.replace(/\s*\((?:recommended|recomendad[oa])\)/gi, '')

/** Las respuestas de una AskUserQuestion y las notas que Dani escribió al lado, cada una como un dicho. */
export function respuestasDe(resultado: unknown): string[] {
  const r = resultado as { answers?: Record<string, unknown>; annotations?: Record<string, { notes?: unknown } | undefined> } | null | undefined
  const elegidas = Object.values(r?.answers ?? {}).flatMap(v => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.map(String) : [])).map(sinMarca)
  const notas = Object.values(r?.annotations ?? {}).flatMap(n => (typeof n?.notes === 'string' ? [n.notes] : []))
  return [...elegidas, ...notas].map(x => x.trim()).filter(Boolean)
}

/**
 * ¿Lo dijo Dani? Cada tramo de la cita (separados por «…» o saltos de línea) tiene que estar en algo que
 * dijo. Un tramo corto («dale», «5%») vale solo si es una respuesta o una línea entera: suelto, aparece en
 * cualquier lado.
 */
export function citaVerificada(cita: string, dichos: readonly string[]): boolean {
  const tramos = sinMarca(cita).split(/\[?(?:…|\.{3})\]?|\n/).map(normalizar).filter(Boolean)
  if (!tramos.length) return false
  const enteros = dichos.map(d => ' ' + normalizar(d) + ' ')
  const lineas = new Set(dichos.flatMap(d => [d, ...d.split(/\n|[.;,] /)]).map(normalizar))
  return tramos.every(t => (t.length < 12 ? lineas.has(t) : enteros.some(d => d.includes(' ' + t + ' '))))
}

const NEGACION = /(?:^| )(?:no|ni|nunca|jamas|tampoco|sin|nadie|ningun|ninguna|excepto|salvo|menos)(?= |$)/

// En el Doc, «(hoy usa total() y guarda uno solo sin fecha)» y «las reglas que hoy no existen:» cuentan cómo es
// ahora. Si además traen una excepción o dicen que algo se mantiene, no son solo eso y quedan.
const COMO_ES_HOY = /\(hoy\b(?:[^()]|\([^()]*\))*\)|\bque hoy no (?:existen?|estan?|están?|hay)\s*(?=:)/gi
const CONDICION = /\b(?:salvo|excepto|menos|pero|sigue|siguen|queda|quedan|debe|deben|solo si)\b/i
const sinComoEsHoy = (frase: string) => frase.replace(COMO_ES_HOY, t => (CONDICION.test(t) ? t : ' '))

// «…, ¿se entiende?» u «…, ok?» al final piden confirmación de que se entendió: la frase sigue siendo una orden
const MULETILLA = /,\s*¿?\s*(?:se entiende|me (?:entend[eé]s|explico)|entend[eé]s|entendido|ok|oka|okey|dale|viste|s[ií])\s*\?+\s*$/i

/**
 * Por qué una cita que existe no alcanza como decisión: es una pregunta de Dani, o le recortaron la
 * negación o la excepción de la frase. undefined si en algún lado la dijo limpia. Con `esDoc`, la descripción
 * de cómo es hoy no cuenta como parte recortada.
 */
export function citaEnganosa(cita: string, dichos: readonly string[], esDoc = false): string | undefined {
  const c = normalizar(sinMarca(cita))
  if (/…|\.{3}/.test(cita)) return 'está recortada con «…»: una decisión se cita con la frase completa'
  let motivo: string | undefined
  for (const d of dichos) {
    for (const frase of d.split(/(?<=[?!;])|(?<=\.)\s|\n/)) {
      const donde = (t: string) => (' ' + t + ' ').indexOf(' ' + c + ' ')
      let f = normalizar(frase)
      if (donde(f) < 0) continue
      // Si la cita incluye esa descripción, se compara con la frase entera
      const limpia = esDoc ? normalizar(sinComoEsHoy(frase)) : f
      if (donde(limpia) >= 0) f = limpia
      const i = donde(f)
      const resto = ' ' + f.slice(0, i) + ' ' + f.slice(i + c.length)
      if (frase.trim().endsWith('?') && !MULETILLA.test(frase)) motivo ??= 'es una pregunta de Dani, no una decisión: «' + frase.trim() + '»'
      else if (NEGACION.test(resto)) motivo ??= 'le falta parte de la frase, que la cambia: «' + frase.trim() + '»'
      else return undefined
    }
  }
  return motivo
}

export type Decision = { decision: string; cita: string; fuente: 'dani' | 'doc' }

/** El texto de los Docs sin lo que firmaron el orquestador o Claude: eso no lo decidió Dani. */
export function docSinFirmados(texto: string): string {
  return texto.split(/\n\s*\n/).filter(p => !/^\W*(?:orquestador|claude code)\s*,/i.test(p)).join('\n\n')
}

// Lo que Dani pega puede ser de otro: sirve de pedido, no de decisión suya. Un pegado largo se guarda cortado, sin cierre
const sinPegado = (t: string) => t.replace(/<pasted_content\b[^>]*>[\s\S]*?(?:<\/pasted_content\b[^>]*>|$)/g, '\n')

/** Las decisiones cuya cita no aparece donde dice, o dice otra cosa, con el motivo. */
export function citasFalsas(decisiones: readonly Decision[], dichos: readonly string[], doc: string): { decision: Decision; motivo: string }[] {
  const docs = [docSinFirmados(doc)]
  const suyos = dichos.map(sinPegado).filter(d => d.trim())
  return decisiones.flatMap(d => {
    const donde = d.fuente === 'doc' ? docs : suyos
    const motivo = citaVerificada(d.cita ?? '', donde)
      ? citaEnganosa(d.cita, donde, d.fuente === 'doc')
      : d.fuente === 'doc' ? 'no está en el Doc (sin contar lo firmado por vos)' : citaVerificada(d.cita ?? '', dichos) ? 'Dani lo pegó, puede ser de otra persona: preguntale si es su decisión' : 'no está en lo que Dani escribió o eligió'
    return motivo ? [{ decision: d, motivo }] : []
  })
}

/** Lo último que dijo Dani, para citar bien al reintentar. */
export function ultimosDichos(dichos: readonly string[]): string {
  const ultimos = dichos.slice(-6).map(d => '- «' + d.replace(/\s+/g, ' ').slice(0, 300) + '»')
  return ultimos.length ? 'Lo último que escribió o eligió Dani:\n' + ultimos.join('\n') : 'Todavía no hay nada registrado que haya escrito Dani en este repo: preguntale.'
}

// --- archivos fuera del plan ---------------------------------------------

/** Una entrada del plan: archivo, carpeta terminada en `/` o patrón con `*`. */
function cubre(entrada: string, archivo: string): boolean {
  const e = entrada.trim().replace(/^\.\//, '').replace(/:\d+(?:-\d+)?$/, '')
  if (!e) return false
  if (e.includes('*')) {
    const re = e.split('**').map(p => p.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*')
    return new RegExp('^' + re + '$').test(archivo)
  }
  return archivo === e || archivo.startsWith(e.replace(/\/$/, '') + '/')
}

/**
 * Las entradas del plan que cubren una carpeta entera (`web/`, `web/*.go`, `web/**`): ahí el control no puede
 * distinguir lo previsto de lo agregado. `tests/test_*.py` no cuenta: nombra algo.
 */
export function entradasAmplias(plan: readonly string[]): string[] {
  return plan.map(p => p.trim()).filter(p => p.endsWith('/') || /(?:^|\/)\*+(?:\.\w+)?$/.test(p))
}

export type Rama = { rama: string; archivos: readonly string[] }

/** Lo que tocó cada rama y no estaba en el plan. La bitácora sesiones/ siempre vale. */
export function fueraDelPlan(plan: readonly string[], ramas: readonly Rama[]): Rama[] {
  return ramas.flatMap(r => {
    const archivos = [...new Set(r.archivos)].filter(a => a && !a.startsWith('sesiones/') && !plan.some(p => cubre(p, a)))
    return archivos.length ? [{ rama: r.rama, archivos }] : []
  })
}

/** `git for-each-ref --format='%(refname:short) %(objectname)'` como rama → sha. */
export function parseRamas(texto: string): Record<string, string> {
  return Object.fromEntries(texto.split('\n').flatMap(l => {
    const m = /^(\S+) ([0-9a-f]{7,})$/.exec(l.trim())
    return m ? [[m[1]!, m[2]!]] : []
  }))
}

/** De qué otro paso es una rama, por el ID que lleva en el nombre. Si lleva el del paso que se informa, de ninguno. */
export function pasoDeRama(rama: string, paso: string, otros: readonly string[]): string | undefined {
  const lleva = (id: string) => {
    const i = id.trim().toLowerCase()
    return /\d/.test(i) && ('-' + rama.toLowerCase().replace(/[^a-z0-9.]+/g, '-') + '-').includes('-' + i.replace(/[^a-z0-9.]+/g, '-') + '-')
  }
  return lleva(paso) ? undefined : otros.find(o => o !== paso && lleva(o))
}

/** El bloque que el mod antepone al informe: lo ve el orquestador aunque el worker no lo cuente. */
export function controlDeArchivos(plan: readonly string[], todas: readonly Rama[], sueltos: readonly string[], ajena: (rama: string) => string | undefined = () => undefined): string {
  const ramas = todas.filter(r => !ajena(r.rama))
  const fuera = fueraDelPlan(plan, ramas)
  const lineas = ['CONTROL DEL MOD (sale de git, no del worker):']
  for (const r of todas) if (ajena(r.rama)) lineas.push('- ' + r.rama + ' es de otro paso (' + ajena(r.rama) + '): ' + r.archivos.length + ' archivos con cambios que no comparé con este plan.')
  if (!ramas.length) lineas.push('- No hay commits nuevos desde que mandó el plan.')
  else if (!fuera.length) lineas.push('- Commits en ' + ramas.map(r => r.rama).join(', ') + ': todos los archivos estaban en el plan.')
  const amplias = entradasAmplias(plan)
  const puntuales = plan.filter(p => !amplias.includes(p.trim()))
  const porAmplias = [...new Set(ramas.flatMap(r => r.archivos))].filter(a => a && !a.startsWith('sesiones/') && amplias.some(p => cubre(p, a)) && !puntuales.some(p => cubre(p, a)))
  if (porAmplias.length) lineas.push('- Entraron por una carpeta o un comodín del plan, no por su nombre: ' + porAmplias.slice(0, 40).join(', ') + (porAmplias.length > 40 ? ' y ' + (porAmplias.length - 40) + ' más' : '') + '. Mirá que todos tengan que ver con el pedido.')
  for (const f of fuera) lineas.push('- ⚠ FUERA DEL PLAN en ' + f.rama + ': ' + f.archivos.slice(0, 30).join(', ') + (f.archivos.length > 30 ? ' y ' + (f.archivos.length - 30) + ' más' : ''))
  if (sueltos.length) lineas.push('- Sin commitear: ' + sueltos.slice(0, 20).join(', '))
  if (fuera.length) lineas.push('Miralos en el diff: o tienen un motivo que Dani aceptaría, o se sacan. Contáselo a Dani.')
  return lineas.join('\n')
}

// --- pausa ---------------------------------------------------------------

// Con la pausa puesta solo se puede mirar y hablar con Dani. Bash no: no hay forma segura de saber qué escribe
const EN_PAUSA = new Set(['Read', 'Grep', 'Glob', 'ToolSearch', 'AskUserQuestion', 'ListAgents', 'TaskStop'])

export function permitidaEnPausa(tool: string): boolean {
  return EN_PAUSA.has(tool)
}

// Qué archivos escribe un comando de Bash y en qué carpeta caen. Sigue los `cd`, las variables que asigna el
// propio comando, las comillas y los subshells. Lo que no se puede saber leyendo (salidas de otros comandos,
// variables de un for o del entorno) queda marcado como desconocido: quien pregunta decide qué hacer.
//
// Best effort: es una red para los descuidos, no una jaula. No ve lo que escribe un programa por dentro
// (python, node, make, xargs), y de una variable asignada en dos ramas de un if toma la última.

// Marca, dentro de una palabra, la parte que no se puede saber
const DESC = '\0'

export type Destino = {
  /** Como está escrito en el comando */
  texto: string
  /** Absoluta y sin `..`. Si no es exacta, la carpeta hasta donde se conoce, terminada en `/` */
  ruta: string
  exacta: boolean
}

export type Palabra = { texto: string; crudo: string }

/** Un comando simple tal como corre, sin asignaciones ni prefijos (`sudo`, `timeout`…). */
export type Corrida = {
  palabras: Palabra[]
  cwd: string
  /** Archivo que recibe con `<` */
  entrada?: Destino
  /** Texto que recibe por un heredoc o `<<<` */
  texto?: string
  /** Lo que escribe: redirecciones y operandos */
  escribe: Destino[]
  /** Agrega con `>>` en vez de pisar */
  suma: boolean
  /** Los comandos que le mandan su salida por `|` */
  tubo?: Corrida[]
}

type Entorno = { cwd: string; home: string; vars: Map<string, string>; corridas?: Corrida[]; heredocs?: string[] }
type Redir = Pick<Corrida, 'entrada' | 'texto' | 'escribe' | 'suma' | 'tubo'>

/** Absoluta y sin `.`, `..` ni barras repetidas. */
export function normalizarRuta(path: string): string {
  const partes: string[] = []
  for (const p of path.split('/')) {
    if (p === '..') partes.pop()
    else if (p && p !== '.') partes.push(p)
  }
  return '/' + partes.join('/')
}

const unir = (cwd: string, path: string) => (path.startsWith('/') || path.startsWith(DESC) ? path : cwd.replace(/\/+$/, '') + '/' + path)

function resolver(p: Palabra, cwd: string): Destino {
  const abs = unir(cwd, p.texto)
  const i = abs.indexOf(DESC)
  if (i < 0) return { texto: p.crudo, ruta: normalizarRuta(abs), exacta: true }
  return { texto: p.crudo, ruta: normalizarRuta(abs.slice(0, abs.lastIndexOf('/', i) + 1)).replace(/\/*$/, '/'), exacta: false }
}

/** La posición del `)` que cierra lo que se abrió antes de `desde`, o el final. */
function cierre(s: string, desde: number): number {
  let nivel = 1
  for (let i = desde; i < s.length; i++) {
    const c = s[i]
    if (c === '\\') i++
    else if (c === "'") i = s.indexOf("'", i + 1) < 0 ? s.length : s.indexOf("'", i + 1)
    else if (c === '"') {
      for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === '\\') i++
    } else if (c === '(') nivel++
    else if (c === ')' && --nivel === 0) return i
  }
  return s.length
}

// Opciones que se llevan la palabra siguiente, por comando
const CON_VALOR: Record<string, RegExp> = {
  touch: /^(?:-[drt]|--date|--reference)$/,
  mkdir: /^(?:-m|--mode)$/,
  truncate: /^(?:-[sr]|--size|--reference)$/,
  cp: /^(?:-S|--suffix)$/,
  mv: /^(?:-S|--suffix)$/,
  ln: /^(?:-S|--suffix)$/,
}

/** Los operandos que escribe un comando simple (sin sus redirecciones). */
function operandos(ws: readonly Palabra[]): Palabra[] {
  const cmd = ws[0]?.texto.split('/').pop() ?? ''
  const args = ws.slice(1)
  if (cmd === 'dd') return args.filter(a => a.texto.startsWith('of=')).map(a => ({ texto: a.texto.slice(3), crudo: a.crudo.replace(/^of=/, '') }))
  const ops: Palabra[] = []
  if (cmd === 'sed' || cmd === 'perl') {
    if (!args.some(a => /^-[^-]*i/.test(a.texto) || a.texto.startsWith('--in-place'))) return []
    let conScript = false
    for (let i = 0; i < args.length; i++) {
      const t = args[i]!.texto
      if (/^-[^-i]*[ef]$/.test(t) || /^--(?:expression|file)$/.test(t)) { conScript = true; i++ }
      else if (/^--(?:expression|file)=/.test(t)) conScript = true
      else if (!t.startsWith('-')) ops.push(args[i]!)
    }
    return conScript ? ops : ops.slice(1)
  }
  if (!['cp', 'mv', 'rm', 'touch', 'mkdir', 'ln', 'rmdir', 'tee', 'truncate'].includes(cmd)) return []
  let carpeta: Palabra | undefined
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    const enCarpeta = ['cp', 'mv', 'ln'].includes(cmd)
    if (enCarpeta && /^(?:-[a-zA-Z]*t|--target-directory)$/.test(a.texto)) carpeta = args[++i]
    else if (enCarpeta && a.texto.startsWith('--target-directory=')) carpeta = { texto: a.texto.slice(19), crudo: a.crudo }
    else if (CON_VALOR[cmd]?.test(a.texto)) i++
    else if (!a.texto.startsWith('-')) ops.push(a)
  }
  // cp y ln solo escriben el destino; los demás tocan todos sus operandos
  if (cmd === 'cp' || cmd === 'ln') return carpeta ? [carpeta] : ops.slice(-1)
  return carpeta ? [...ops, carpeta] : ops
}

const ASIGNA = /^([A-Za-z_]\w*)(\+?)=/
const PREFIJO = new Set(['sudo', 'env', 'command', 'nohup', 'time', 'exec', 'do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{'])

/** Corre un comando simple ya partido: cambia el entorno si es una asignación o un cd, y suma lo que escribe. */
function ejecutar(palabras: Palabra[], env: Entorno, salida: Destino[], redir: Redir) {
  let ws = palabras
  const asignadas: Palabra[] = []
  for (;;) {
    const p = ws[0]
    if (!p) break
    if (ASIGNA.test(p.crudo)) asignadas.push(p)
    else if (p.crudo === 'timeout') { ws = ws.slice(1); while (ws[0]?.texto.startsWith('-')) ws = ws.slice(1) }
    else if (!PREFIJO.has(p.crudo)) break
    ws = ws.slice(1)
  }
  const asignar = (p: Palabra) => {
    const m = ASIGNA.exec(p.crudo)
    if (m) env.vars.set(m[1]!, m[2] ? DESC : p.texto.slice(m[0].length))
  }
  const cmd = ws[0]?.crudo
  // `A=1 cmd` vale solo para cmd; `A=1` suelto queda
  if (!cmd) return asignadas.forEach(asignar)
  if (['export', 'local', 'declare', 'readonly', 'typeset'].includes(cmd)) return ws.slice(1).forEach(asignar)
  if (cmd === 'for' || cmd === 'read' || cmd === 'mapfile' || cmd === 'readarray') {
    for (const p of cmd === 'for' ? ws.slice(1, 2) : ws.slice(1)) if (/^[A-Za-z_]\w*$/.test(p.crudo)) env.vars.set(p.crudo, DESC)
    return
  }
  if (cmd === 'cd' || cmd === 'pushd') {
    const a = ws.slice(1).find(p => p.texto === '-' || !p.texto.startsWith('-'))
    env.cwd = !a ? env.home || DESC : a.texto === '-' ? DESC : unir(env.cwd, a.texto)
    return
  }
  if (cmd === 'popd') { env.cwd = DESC; return }
  const tocados = operandos(ws).map(p => resolver(p, env.cwd))
  salida.push(...tocados)
  env.corridas?.push({ ...redir, palabras: ws, cwd: env.cwd, escribe: [...redir.escribe, ...tocados] })
}

function recorrer(s: string, env: Entorno, salida: Destino[]) {
  const copia = (): Entorno => ({ ...env, vars: new Map(env.vars) })
  const pila: Entorno[] = []
  let palabras: Palabra[] = []
  let texto = ''
  let crudo = ''
  let abierta = false
  // Qué es la próxima palabra: el destino de una redirección, algo que se lee, o parte del comando
  let redir: 'escribe' | 'lee' | '' = ''
  let op = ''
  const nueva = (): Redir => ({ escribe: [], suma: false })
  let actual = nueva()
  // Dónde empieza, en env.corridas, lo que un `|` le pasa al comando siguiente
  const cuantas = () => env.corridas?.length ?? 0
  let inicio = cuantas()
  let tubo = false
  const bloques: number[] = []

  const terminar = () => {
    if (!abierta) return
    const p = { texto, crudo }
    texto = crudo = ''
    abierta = false
    if (redir === 'escribe') {
      const d = resolver(p, env.cwd)
      salida.push(d)
      actual.escribe.push(d)
      actual.suma ||= op.includes('>>')
    } else if (redir === 'lee') {
      if (op === '<' || op === '<>') actual.entrada = resolver(p, env.cwd)
      else if (op === '<<<') actual.texto = p.texto
      else actual.texto = env.heredocs?.[Number(/^HD__(\d+)$/.exec(p.texto)?.[1] ?? -1)]
    }
    else palabras.push(p)
    redir = ''
  }
  const cerrar = () => {
    terminar()
    redir = ''
    if (palabras.length) {
      const primera = palabras[0]!.crudo
      if (/^(?:\{|for|while|until|if|case)$/.test(primera)) bloques.push(inicio)
      if (tubo) actual.tubo = env.corridas?.slice(inicio)
      if (/^(?:\}|done|fi|esac)$/.test(primera)) inicio = bloques.pop() ?? inicio
      else ejecutar(palabras, env, salida, actual)
      tubo = false
    }
    actual = nueva()
    palabras = []
  }
  const sumar = (valor: string, escrito: string) => {
    texto += valor
    crudo += escrito
    abierta = true
  }
  /** Lo que empieza en s[i] === '$' o '`'. Devuelve hasta dónde llegó. */
  const expandir = (i: number, conComillas: boolean): number => {
    const suma = (valor: string, fin: number) => {
      // Sin comillas, un valor con espacios son varias palabras
      const partes = conComillas ? [valor] : valor.split(/\s+/)
      partes.forEach((v, n) => {
        if (n) terminar()
        if (v || n === 0) sumar(v, s.slice(i, fin))
      })
      return fin
    }
    if (s[i] === '`') {
      const fin = s.indexOf('`', i + 1)
      recorrer(s.slice(i + 1, fin < 0 ? s.length : fin), copia(), salida)
      return suma(DESC, fin < 0 ? s.length : fin + 1)
    }
    if (s.startsWith('$((', i)) return suma(DESC, cierre(s, i + 2) + 1)
    if (s.startsWith('$(', i)) {
      const fin = cierre(s, i + 2)
      const dentro = s.slice(i + 2, fin)
      recorrer(dentro, copia(), salida)
      // La carpeta del propio script, si se sabe cuál es
      const propio = /^\s*dirname\s+(?:--\s+)?"?\$(?:0|\{0\}|\{?BASH_SOURCE(?:\[0\])?\}?)"?\s*$/.test(dentro) ? env.vars.get('0') : undefined
      if (propio) return suma(propio.slice(0, propio.lastIndexOf('/')) || '/', fin + 1)
      return suma(dentro.trim() === 'pwd' ? env.cwd : /^\s*mktemp(?:\s+-[dqu]+)*\s*$/.test(dentro) ? '/tmp/' + DESC : DESC, fin + 1)
    }
    const m = /^\$(?:(\w+)|\{(\w+)\})/.exec(s.slice(i))
    if (m) {
      const nombre = (m[1] ?? m[2])!
      const valor = nombre === 'HOME' ? env.home || DESC : nombre === 'PWD' ? env.cwd : (env.vars.get(nombre) ?? DESC)
      return suma(valor, i + m[0].length)
    }
    if (s[i + 1] === '{') {
      const fin = s.indexOf('}', i)
      return suma(DESC, fin < 0 ? s.length : fin + 1)
    }
    if (/[@*#?$!-]/.test(s[i + 1] ?? '')) return suma(DESC, i + 2)
    sumar('$', '$')
    return i + 1
  }

  for (let i = 0; i < s.length; ) {
    const c = s[i]!
    // Dentro de [[ ]] los signos < y > comparan
    const comparando = palabras[0]?.crudo === '[[' && !palabras.some(p => p.crudo === ']]')
    if (c === '\\') {
      if (s[i + 1] !== '\n') sumar(s[i + 1] ?? '', s.slice(i, i + 2))
      i += 2
    } else if (c === "'") {
      const fin = s.indexOf("'", i + 1) < 0 ? s.length : s.indexOf("'", i + 1)
      sumar(s.slice(i + 1, fin), s.slice(i, fin + 1))
      i = fin + 1
    } else if (c === '"') {
      sumar('', '"')
      for (i++; i < s.length && s[i] !== '"'; ) {
        if (s[i] === '\\' && /["\\$`\n]/.test(s[i + 1] ?? '')) { sumar(s[i + 1] === '\n' ? '' : s[i + 1]!, s.slice(i, i + 2)); i += 2 }
        else if (s[i] === '$' || s[i] === '`') i = expandir(i, true)
        else { sumar(s[i]!, s[i]!); i++ }
      }
      sumar('', '"')
      i++
    } else if (c === '$' || c === '`') i = expandir(i, false)
    else if (c === '~' && (!abierta || /^\w+=$/.test(crudo)) && /^(?:[/\s;&|)]|$)/.test(s.slice(i + 1, i + 2))) { sumar(env.home || DESC, '~'); i++ }
    else if (c === '#' && !abierta) { const fin = s.indexOf('\n', i); i = fin < 0 ? s.length : fin }
    else if (c === ' ' || c === '\t') { terminar(); i++ }
    else if ((c === '<' || c === '>') && s[i + 1] === '(') {
      const fin = cierre(s, i + 2)
      recorrer(s.slice(i + 2, fin), copia(), salida)
      // El operando es un descriptor, no un archivo
      sumar('/dev/fd/', s.slice(i, fin + 1))
      i = fin + 1
    } else if (!comparando && (c === '>' || c === '<' || (c === '&' && s[i + 1] === '>'))) {
      // `2>`: el número es el descriptor, no una palabra
      if (/^\d+$/.test(crudo)) { texto = crudo = ''; abierta = false }
      terminar()
      op = /^(?:&>>?|>>|>\||>&|<<<|<<-?|<>|<&|>|<)/.exec(s.slice(i))![0]
      i += op.length
      const copiaFd = op.endsWith('&') ? /^\s*(?:\d+-?|-)/.exec(s.slice(i)) : null
      if (copiaFd) i += copiaFd[0].length
      else redir = op.includes('>') ? 'escribe' : 'lee'
    } else if (c === ';' || c === '\n' || c === '|' || c === '&') {
      if (comparando && c !== ';' && c !== '\n') i++
      else {
        cerrar()
        if (c === '|' && s[i + 1] !== '|') { tubo = true; i++ }
        else { i += s[i + 1] === c && c !== ';' ? 2 : 1; inicio = cuantas(); tubo = false }
      }
    } else if (c === '(') {
      if (s[i + 1] === '(' && !abierta && !palabras.length) i = cierre(s, i + 1) + 1
      else if (comparando) i++
      // `A=(x y)`: una lista
      else if (/^\w+\+?=$/.test(crudo)) { const fin = cierre(s, i + 1); sumar(DESC, s.slice(i, fin + 1)); i = fin + 1 }
      else { cerrar(); pila.push(copia()); bloques.push(inicio); i++ }
    } else if (c === ')') {
      if (comparando) { i++; continue }
      cerrar()
      const previo = pila.pop()
      if (previo) { env = previo; inicio = bloques.pop() ?? inicio }
      i++
    } else { sumar(c, c); i++ }
  }
  cerrar()
}

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g

/**
 * Archivos que un comando Bash escribiría o borraría: redirecciones, `tee`, `sed -i`/`perl -i`, `dd of=`,
 * `truncate`, y los operandos de `cp`, `mv`, `rm`, `touch`, `mkdir`, `ln`. `cwd` es la carpeta donde arranca.
 */
export function destinosBash(comando: string, cwd: string, home = ''): Destino[] {
  const salida: Destino[] = []
  recorrer(comando.replace(HEREDOC, '<<$2$3'), { cwd: cwd || '/', home, vars: new Map() }, salida)
  return salida
}

/** Los comandos simples que correría un comando de Bash, en orden. `script` es la ruta del archivo si sale de uno. */
export function corridasBash(comando: string, cwd: string, home = '', script = ''): Corrida[] {
  const corridas: Corrida[] = []
  const heredocs: string[] = []
  const sinCuerpos = comando.replace(HEREDOC, (todo: string, _c: string, _m: string, resto: string) => {
    const cuerpo = todo.slice(todo.indexOf('\n') + 1)
    heredocs.push(cuerpo.slice(0, cuerpo.lastIndexOf('\n')))
    return '<<HD__' + (heredocs.length - 1) + resto
  })
  recorrer(sinCuerpos, { cwd: cwd || '/', home, vars: new Map(script ? [['0', script]] : []), corridas, heredocs }, [])
  return corridas
}

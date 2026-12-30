// Los scripts que se mandan a un servidor desde un archivo (`ssh srv 'bash -s' < leer.sh`, `cat leer.py | ssh …`),
// también desde adentro de otro script local. El mod los lee antes de que corran y busca lo mismo que en un comando
// escrito a mano. Lo que no puede leer, no pasa.
//
// Best effort: no ve un script que ya está en el servidor, ni un ssh que abre un programa (python, make), ni un
// archivo que cambia después de esta revisión.

import { corridasBash, type Corrida, type Destino } from './bash.ts'
import { loQueEscribe, tocaServidor } from './canal.ts'

type Leer = (path: string) => Promise<string | null>

const SHELL = /(?:^|[\s;&|(/])(?:ba|z|da|k)?sh(?=\s|$|[;&|)])/
const PROGRAMA = /\b(?:python[\d.]*|psql|node|perl|ruby)\b/
const SSH_CON_VALOR = /^-[bcDEeFIiJLlmOopQRSWw]$/
// Lo que copia o recorta un archivo sin inventar nada: alcanza con leer el original
const COPIA = new Set(['cat', 'sed', 'head', 'tail', 'grep', 'egrep', 'awk', 'tr', 'cut', 'tee', 'envsubst'])
const PROFUNDIDAD = 4

const REGLA = 'En los servidores solo se lee: lo que cambia algo lo corre Dani. No lo mandes de otra forma: si solo leía, el mod se equivocó, decíselo a Dani.'
const nombre = (c: Corrida) => c.palabras[0]?.texto.split('/').pop() ?? ''

/** Lo que `ssh` corre del otro lado, con las variables locales ya resueltas. */
function comandoRemoto(c: Corrida): string {
  const t = c.palabras.slice(1).map(p => p.texto)
  let i = 0
  while (i < t.length && t[i]!.startsWith('-')) i += SSH_CON_VALOR.test(t[i]!) ? 2 : 1
  return t.slice(i + 1).join(' ')
}

/** El archivo local que corre un comando: `bash x.sh`, `source x.sh`, `./x.sh`. */
function scriptLocal(c: Corrida): string | undefined {
  const n = nombre(c)
  if (/^(?:bash|sh|zsh|dash|ksh|source|\.)$/.test(n)) {
    const args = c.palabras.slice(1).map(p => p.texto)
    if (args.some(a => /^-[a-z]*[cn]/.test(a))) return undefined
    return args.find(a => !a.startsWith('-'))
  }
  const cmd = c.palabras[0]?.texto ?? ''
  return cmd.includes('/') && !/^\/(?:usr|bin|sbin|opt)\//.test(cmd) ? cmd : undefined
}

/** El motivo para no correr `comando` por lo que hay en los scripts que usa, o undefined. */
export async function scriptProhibido(comando: string, cwd: string, home: string, leer: Leer, script = '', nivel = 0): Promise<string | undefined> {
  const corridas = corridasBash(comando, cwd, home, script)
  // Lo que ya escribió este mismo comando: el texto si vino de un heredoc, null si no se puede saber
  const escritos = new Map<string, string | null>()

  const contenido = async (d: Destino): Promise<{ texto: string } | { falla: string }> => {
    if (!d.exacta) return { falla: 'no puedo saber qué archivo es ' + d.texto + '. Repetí el comando con la ruta completa.' }
    if (escritos.has(d.ruta)) {
      const t = escritos.get(d.ruta)
      return t == null ? { falla: d.ruta + ' se arma en este mismo comando y no puedo leerlo antes. Crealo en un comando y mandalo en el siguiente.' } : { texto: t }
    }
    const t = await leer(d.ruta)
    return t === null ? { falla: 'no pude leer ' + d.ruta + ', y lo que va al servidor se revisa antes. Si lo arma este mismo comando, crealo primero y mandalo en el siguiente.' } : { texto: t }
  }
  const ruta = (texto: string, desde: string): Destino => {
    const [c] = corridasBash("cat < '" + texto.replace(/'/g, '') + "'", desde, home)
    return texto.includes('\0') || !c?.entrada ? { texto: texto.replace(/\0/g, '…'), ruta: '', exacta: false } : { ...c.entrada, texto }
  }

  /** Lo que un comando manda por el `|`. */
  const mandado = async (c: Corrida): Promise<{ texto: string } | { falla: string }> => {
    if (c.texto !== undefined) return { texto: c.texto }
    if (c.entrada) return contenido(c.entrada)
    const n = nombre(c)
    const args = c.palabras.slice(1).map(p => p.texto).filter(a => !a.startsWith('-'))
    if (n === 'echo' || n === 'printf') return args.some(a => a.includes('\0')) ? { falla: 'no puedo leer lo que arma ' + n + '. Guardalo en un archivo y mandá ese archivo.' } : { texto: args.join(' ') }
    if (!COPIA.has(n)) return { falla: 'no puedo leer lo que ' + n + ' le manda al servidor. Guardalo en un archivo y, en otro comando, mandá ese archivo.' }
    const textos: string[] = []
    for (const a of args) {
      const r = await contenido(ruta(a, c.cwd))
      if ('texto' in r) textos.push(r.texto)
      else if (n === 'cat') return r
    }
    // Un filtro en el medio (`cat x | sed …`) no agrega archivos; si es el primero, tiene que haber leído alguno
    return textos.length || c.tubo ? { texto: textos.join('\n') } : { falla: 'no pude leer lo que ' + n + ' le manda al servidor.' }
  }

  for (const c of corridas) {
    if (nombre(c) === 'nice') c.palabras = c.palabras.slice(/^-n$/.test(c.palabras[1]?.texto ?? '') ? 3 : /^-/.test(c.palabras[1]?.texto ?? '') ? 2 : 1)
    if (nombre(c) === 'ssh') {
      const remoto = comandoRemoto(c)
      const shell = !remoto.trim() || SHELL.test(remoto)
      if (shell || PROGRAMA.test(remoto)) {
        const partes = c.entrada ? [await contenido(c.entrada)] : c.texto !== undefined ? [{ texto: c.texto }] : await Promise.all((c.tubo ?? []).map(mandado))
        for (const p of partes) if ('falla' in p) return p.falla
        const malo = loQueEscribe(partes.map(p => ('texto' in p ? p.texto : '')).join('\n'), !shell)
        if (malo) return (c.entrada ? 'el script ' + c.entrada.texto : 'lo que se manda') + ' cambia algo en el servidor: «' + malo.replace(/\s+/g, ' ').slice(0, 120) + '». ' + REGLA
      }
    } else {
      const local = scriptLocal(c)
      if (local && nivel < PROFUNDIDAD) {
        const d = ruta(local, c.cwd)
        const r = d.exacta ? await contenido(d) : { falla: '' }
        // Un script local que no toca servidores no es asunto de este control
        if ('texto' in r && /\b(?:ssh|scp|rsync|aws)\b|\.sh\b/.test(r.texto) && !r.texto.includes('\0')) {
          if (/^#!.*\b(?:python|node|perl|ruby)/.test(r.texto)) continue
          const codigo = r.texto.replace(/^[ \t]*#.*$/gm, '')
          if (tocaServidor(codigo)) return 'el script ' + local + ' cambia algo en un servidor. ' + REGLA
          const adentro = await scriptProhibido(codigo, c.cwd, home, leer, d.ruta, nivel + 1)
          if (adentro) return 'en ' + local + ': ' + adentro
        }
      }
    }
    for (const d of c.escribe) {
      if (!d.exacta) continue
      const previo = c.suma ? (escritos.has(d.ruta) ? escritos.get(d.ruta)! : await leer(d.ruta)) : ''
      escritos.set(d.ruta, nombre(c) === 'cat' && c.texto !== undefined && previo !== null ? previo + c.texto + '\n' : null)
    }
  }
  return undefined
}

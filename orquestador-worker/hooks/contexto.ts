import type { EngineInterface } from 'claude-code'

// Detecta una compactación por la caída del contexto: el evento session.compact no les llega a los mods del
// usuario. Se compara contra el máximo que tuvo la sesión y se mide después de cada herramienta, no solo
// cuando llega un mensaje: si no, lo que crece entre un mensaje y otro tapa la caída.
//
// El mismo archivo está en flujo-work y en orquestador-worker, porque cada mod se instala solo: un arreglo va en los dos.

export async function tokensDeContexto($: EngineInterface): Promise<number | undefined> {
  try {
    return (await $.session.usage()).context.tokens
  } catch {
    return undefined
  }
}

/** ¿Cayó a menos de la mitad? Al compactar queda entre el 20 y el 46 % de lo que había. */
export function seCompacto(maximo: number, ahora: number | undefined): boolean {
  return ahora !== undefined && ahora > 0 && maximo > 0 && ahora < maximo / 2
}

// En su propia clave: guardarlo con el resto del estado pisaría lo que cambie otra herramienta en paralelo
async function claveContexto($: EngineInterface): Promise<string> {
  return 'contexto:' + (await $.session.id())
}

/** Las reglas acaban de viajar: se mide desde acá. */
export async function empezarAMedir($: EngineInterface) {
  await $.store.set(await claveContexto($), (await tokensDeContexto($)) ?? 0)
}

async function medir($: EngineInterface): Promise<boolean> {
  const ahora = await tokensDeContexto($)
  if (!ahora) return false
  const k = await claveContexto($)
  const maximo = ((await $.store.get(k)) as number | undefined) ?? 0
  const cayo = seCompacto(maximo, ahora)
  // No escribe en cada herramienta: alcanza con saber el máximo con un 5 % de error
  if (cayo || ahora > maximo * 1.05) await $.store.set(k, ahora)
  return cayo
}

// De a una: dos herramientas en paralelo verían la misma caída y mandarían las reglas dos veces
let cola: Promise<unknown> = Promise.resolve()

/** Mide el contexto. true una sola vez por compactación: quien pregunta tiene que mandar las reglas. */
export function huboCompactacion($: EngineInterface): Promise<boolean> {
  const turno = cola.then(() => medir($))
  cola = turno.catch(() => undefined)
  return turno.catch(() => false)
}

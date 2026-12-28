import { expect, mock, test } from 'claude-code/testing'
import { aprobacionInvalida, armarMensaje, elegirPar, mensajeInvalido, tocaServidor } from '../hooks/canal.ts'
import type { Ficha } from '../hooks/canal.ts'
import { bloqueo } from '../hooks/register.ts'

const ROOT = '/repo/app'
const ficha = (sesion: string, rol: Ficha['rol'], root = ROOT, comun = '/repo/app/.git'): Ficha => ({ sesion, rol, root, comun })

test('elegirPar: rol opuesto, viva y del mismo repo; ante la duda no adivina', () => {
  const yo = ficha('o', 'orquestador')
  expect(elegirPar(yo, [yo, ficha('w', 'worker')], new Set(['o', 'w']))).toEqual({ ok: true, sesion: 'w' })
  expect(elegirPar(yo, [ficha('w', 'worker')], new Set(['o'])).ok).toBe(false)
  expect(elegirPar(yo, [ficha('w', 'worker', '/repo/otro', '/repo/otro/.git')], new Set(['w'])).ok).toBe(false)
  // otro worktree del mismo repo sirve si es el único; si hay uno en la carpeta, gana ese
  const wt = ficha('w2', 'worker', '/repo/app-f3')
  expect(elegirPar(yo, [wt], new Set(['w2']))).toEqual({ ok: true, sesion: 'w2' })
  expect(elegirPar(yo, [wt, ficha('w', 'worker')], new Set(['w', 'w2']))).toEqual({ ok: true, sesion: 'w' })
  expect(elegirPar(yo, [ficha('a', 'worker'), ficha('b', 'worker')], new Set(['a', 'b'])).ok).toBe(false)
})

test('mensajes: cada rol manda lo suyo y el pedido lleva las palabras de Dani', () => {
  expect(mensajeInvalido('worker', { tipo: 'pedido', paso: 'F1', texto: 'x' })).toMatch(/«pedido» no/)
  expect(mensajeInvalido('orquestador', { tipo: 'pedido', paso: 'F1', texto: 'x' })).toMatch(/textual/)
  expect(mensajeInvalido('worker', { tipo: 'plan', paso: 'F1', texto: 'x' })).toBe(undefined)
  expect(armarMensaje('orquestador', { tipo: 'pedido', paso: 'F1', texto: 'hacé Y', palabras_de_dani: 'quiero Y' })).toMatch(/^\[orquestador → worker\] PEDIDO · F1\n[\s\S]*«quiero Y»[\s\S]*hacé Y/)
})

test('aprobacionInvalida: no aprueba con decisiones de Dani pendientes ni un plan viejo', () => {
  const p = { estado: 'pendiente' as const, plan: 'F1-a', at: 1 }
  const a = { plan_id: 'F1-a', decisiones_de_dani: 'ninguna', pendientes_de_dani: [] as string[] }
  expect(aprobacionInvalida(a, p)).toBe(undefined)
  expect(aprobacionInvalida({ ...a, pendientes_de_dani: ['¿quién puede borrar?'] }, p)).toMatch(/quién puede borrar/)
  expect(aprobacionInvalida({ ...a, plan_id: 'F1-viejo' }, p)).toMatch(/no es el último/)
  expect(aprobacionInvalida(a, null)).toMatch(/no tiene un plan/)
  expect(aprobacionInvalida(a, { ...p, estado: 'revocado' })).toMatch(/no tiene un plan/)
})

test('tocaServidor: leer sí, cambiar no', () => {
  for (const c of [
    'ssh srv "docker logs app --tail 50"', "ssh -p 22 srv 'cat /etc/x 2>/dev/null | grep rm'", 'ssh srv systemctl status app', 'ssh srv "docker compose ps"',
    'ssh srv "git log -3" > /tmp/x', 'scp srv:/var/log/a.log /tmp/a.log', 'rsync -a srv:/x/ ./x/', 'aws --profile p ec2 describe-instances', 'aws s3 ls',
    'git commit -m "ssh srv docker restart app"', 'docker compose up -d', 'rm -rf build', 'ssh srv "ls" && rm x',
  ]) expect([c, tocaServidor(c)]).toEqual([c, false])
  for (const c of [
    'ssh srv "sudo systemctl restart app"', "ssh -i k.pem u@srv 'cd /app && git pull && docker compose up -d --build'", 'ssh srv docker restart app', 'ssh srv "echo x > /etc/y"',
    'ssh srv <<EOF\ncd /app\npm2 restart app\nEOF', 'scp a.tgz srv:/tmp/', 'rsync -a ./x/ u@srv:/x/', 'aws ec2 stop-instances --instance-ids i', 'cd x && ssh srv "alembic upgrade head"',
  ]) expect([c, tocaServidor(c)]).toEqual([c, true])
})

test('nadie escribe a mano el estado del canal', () => {
  const permiso = '/home/x/.claude/state/orquestador-worker/canal/w.permiso.json'
  for (const rol of ['worker', 'orquestador'] as const) {
    expect(bloqueo(rol, { tool: 'Write', file_path: permiso }, ROOT, ROOT, 'docs')).toMatch(/lo escribe solo el mod/)
    expect(bloqueo(rol, { tool: 'Bash', command: 'echo x > ' + permiso }, ROOT, ROOT, 'docs')).toMatch(/lo escribe solo el mod/)
    expect(bloqueo(rol, { tool: 'Bash', command: 'ssh srv "pm2 restart app"' }, ROOT, ROOT, 'docs')).toMatch(/solo se lee/)
  }
})

test('enviar y aprobar_plan: el orquestador manda, aprueba y el permiso queda escrito', async ($, on) => {
  mock.clock(on, { now: 1_000 })
  mock.store(on)
  mock.env(on, { HOME: '/h' })
  const CANAL = '/h/.claude/state/orquestador-worker/canal/'
  const disco: Record<string, string> = { [CANAL + 'w.permiso.json']: '{"estado":"pendiente","plan":"F1-a","at":5}' }
  const enviados: { to: unknown; text: string }[] = []
  on('ui.status', () => ({ value: undefined }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'o' }))
  on('session.cwd', () => ({ value: ROOT }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1, window: 2 }, rateLimits: [] } }) as never)
  on('tool.register', () => ({ value: undefined }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('process.run', (_$, e) => {
    const argv = (e as unknown as { argv: string[] }).argv.join(' ')
    const stdout = argv.includes('.claude/sessions') ? '{"sessionId":"o"}\n{"sessionId":"w"}'
      : argv.includes('ficha') ? JSON.stringify(ficha('w', 'worker')) : argv.includes('common-dir') ? ROOT + '/.git' : ROOT
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.read', (_$, e) => {
    const t = disco[String((e as unknown as { path: string }).path)]
    if (t === undefined) throw new Error('ENOENT')
    return { value: t } as never
  })
  on('fs.write', (_$, e) => {
    const w = e as unknown as { path: string; text: string }
    disco[w.path] = w.text
    return { value: undefined } as never
  })
  on('session.send', (_$, e) => {
    enviados.push({ to: e.to, text: e.text })
    return { isDelivered: true }
  })
  on('tool.call', () => ({ result: 'ok' }))
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  const llamar = async (tool: string, input: object) => (await $.tool.call({ tool, ...input } as never)) as { deny?: string; result?: string }
  const APROBAR = 'mcp__orquestador-worker__aprobar_plan'
  const ENVIAR = 'mcp__orquestador-worker__enviar'

  expect((await llamar(ENVIAR, { tipo: 'pedido', paso: 'F1', texto: 'x' })).deny).toMatch(/no tiene rol/)
  await $.command.run({ command: 'orquestador', args: 'hola' } as never)
  expect(JSON.parse(disco[CANAL + 'o.ficha.json']!)).toEqual(ficha('o', 'orquestador'))

  expect((await llamar(APROBAR, { plan_id: 'F1-a', decisiones_de_dani: 'ninguna', pendientes_de_dani: ['p'] })).deny).toMatch(/sin tomar/)
  expect((await llamar(APROBAR, { plan_id: 'F1-a', decisiones_de_dani: 'ninguna', pendientes_de_dani: [] })).result).toMatch(/aprobado/)
  expect(JSON.parse(disco[CANAL + 'w.permiso.json']!)).toEqual({ estado: 'aprobado', plan: 'F1-a', at: 1_000 })
  expect(enviados[0]!.text).toMatch(/PLAN APROBADO · F1-a/)
  // un pedido nuevo vuelve a cerrar la edición
  expect((await llamar(ENVIAR, { tipo: 'pedido', paso: 'F2', texto: 'x', palabras_de_dani: 'y' })).result).toMatch(/Enviado al worker/)
  expect(JSON.parse(disco[CANAL + 'w.permiso.json']!).estado).toBe('revocado')
  // el worker no se aprueba solo
  await $.command.run({ command: 'worker', args: 'x' } as never)
  expect((await llamar(APROBAR, { plan_id: 'F2-a', decisiones_de_dani: 'ninguna', pendientes_de_dani: [] })).deny).toMatch(/los aprueba el orquestador/)
})

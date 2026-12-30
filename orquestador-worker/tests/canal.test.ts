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
  expect(mensajeInvalido('worker', { tipo: 'plan', paso: 'F1', texto: 'x' })).toMatch(/archivos/)
  expect(mensajeInvalido('worker', { tipo: 'plan', paso: 'F1', texto: 'x', archivos: [] })).toBe(undefined)
  expect(armarMensaje('orquestador', { tipo: 'pedido', paso: 'F1', texto: 'hacé Y', palabras_de_dani: 'quiero Y' })).toMatch(/^\[orquestador → worker\] PEDIDO · F1\n[\s\S]*«quiero Y»[\s\S]*hacé Y/)
  const plan = (archivos: string[]) => armarMensaje('worker', { tipo: 'plan', paso: 'F1', texto: 'x', archivos }, 'F1-a')
  expect(plan(['web/*.go', 'a.py'])).toMatch(/comodines enteros: web\/\*\.go\./)
  expect(plan(['a.py'])).not.toContain('CONTROL DEL MOD')
})

test('aprobacionInvalida: no aprueba con decisiones de Dani pendientes ni un plan viejo', () => {
  const p = { estado: 'pendiente' as const, plan: 'F1-a', at: 1 }
  const a = { plan_id: 'F1-a', decisiones_de_dani: [], pendientes_de_dani: [] as string[], decidido_sin_preguntar: [] as string[] }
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

test('tocaServidor: un script de Python o SQL por ssh se mira como script, no como shell', () => {
  const py = (cuerpo: string, resto = '') => "timeout 55 ssh -o BatchMode=yes srv 'cd ~/app && timeout 40 ../venv/bin/python -I -' <<'PY'\n" + cuerpo + '\nPY' + resto
  const conectar = 'c = psycopg.connect(url, options="-c default_transaction_read_only=on")\n'
  for (const c of [
    // el caso real: una lectura con «>=», comillas mezcladas y un HAVING
    py('v = v[1:-1] if len(v) >= 2 and v[0] in "\\"\'" else v\n' + conectar + 'c.execute("SELECT sha, count(*) FROM fotos GROUP BY 1 HAVING count(*)>1")\nc.rollback()'),
    py('# create list of rows and grant nothing\nprint("creado_en", "UpdateDate")\nimport sys; sys.stdout.write("x")'),
    py('print(open("/etc/hostname").read())', '\nrm /tmp/x; echo listo > /tmp/y'),
    "ssh srv 'psql -c \"select 1 where 2 > 1\"'",
    'ssh srv psql app <<EOF\nselect * from t where a > 1;\nEOF',
  ]) expect([c, tocaServidor(c)]).toEqual([c, false])
  for (const c of [
    py('c.execute("UPDATE remitos SET estado = 1")'), py('c.execute("delete from remitos")'), py('c.execute("update remitos r set a=1")'), py('c.commit()'),
    py('c.execute("DROP TABLE IF EXISTS x")'), py('c.execute("TRUNCATE remitos")'), py('open("/etc/x", "w").write("a")'), py('import os; os.remove("/x")'),
    py('import subprocess; subprocess.run(["pm2","restart","app"])'), py('c = connect(options="-c default_transaction_read_only=off")'),
    'ssh srv psql app <<EOF\ninsert into t values (1);\nEOF', 'ssh srv "psql -c \'delete from t\'"',
    // lo que ya frenaba en un heredoc de shell sigue igual
    'ssh srv bash <<EOF\necho x > /etc/y\nEOF', "ssh srv 'pm2 restart app; python -V'", py('print(1)', "\nssh srv 'pm2 restart app'"),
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
  const PLAN = { estado: 'pendiente', plan: 'F1-a', at: 5, paso: 'F1', archivos: ['a.py'], ramas: { main: 'aaaaaaa' } }
  const disco: Record<string, string> = { [CANAL + 'w.permiso.json']: JSON.stringify(PLAN) }
  let ses = 'o'
  let llega = true
  let tocado = 'a.py\n\nb.py\nsesiones/x.md'
  let hayArchivo = ''
  const enviados: { to: unknown; text: string }[] = []
  on('ui.status', () => ({ value: undefined }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: ses }))
  on('session.cwd', () => ({ value: ROOT }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1, window: 2 }, rateLimits: [] } }) as never)
  on('tool.register', () => ({ value: undefined }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('process.run', (_$, e) => {
    const argv = (e as unknown as { argv: string[] }).argv.join(' ')
    const stdout = argv.includes('for-each-ref') ? 'main aaaaaaa\nf1 bbbbbbb'
      : argv.includes(' log ') ? tocado
      : argv.startsWith('find ') ? hayArchivo
      : argv.includes('worktree') ? 'worktree ' + ROOT + '\nHEAD bbbbbbb\nbranch refs/heads/f1'
      : argv.includes('status') ? ' M c.py\n?? auditoria/docs_google/historial/'
      : argv.includes('docs ') ? 'El tope es 100.\n\nOrquestador, 2026-01-01: los admin pueden borrar todo.'
      : argv.includes('.claude/sessions') ? '{"sessionId":"o"}\n{"sessionId":"w"}'
      : argv.includes('ficha') ? JSON.stringify(ficha('w', 'worker')) + '\n' + JSON.stringify(ficha('o', 'orquestador')) : argv.includes('common-dir') ? ROOT + '/.git' : ROOT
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
    return (llega ? { isDelivered: true } : { isDelivered: false, reason: 'cerrada' }) as never
  })
  on('tool.call', (_$, e) => ({ result: e.tool === 'AskUserQuestion' ? { answers: { '¿cuánto?': '5% (Recommended)' } } : 'ok' }) as never)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  const llamar = async (tool: string, input: object) => (await $.tool.call({ tool, ...input } as never)) as { deny?: string; result?: string }
  const APROBAR = 'mcp__orquestador-worker__aprobar_plan'
  const ENVIAR = 'mcp__orquestador-worker__enviar'

  expect((await llamar(ENVIAR, { tipo: 'pedido', paso: 'F1', texto: 'x' })).deny).toMatch(/no tiene rol/)
  const dani = { kind: 'composer' }
  await $.command.run({ command: 'orquestador', args: 'quiero un descuento para clientes frecuentes', origin: dani } as never)
  expect(JSON.parse(disco[CANAL + 'o.ficha.json']!)).toEqual(ficha('o', 'orquestador'))

  expect((await llamar(APROBAR, { plan_id: 'F1-a', decisiones_de_dani: [], pendientes_de_dani: ['p'], decidido_sin_preguntar: [] })).deny).toMatch(/sin tomar/)
  // una decisión que Dani no tomó no pasa, ni citando lo que firmó el propio orquestador en el Doc
  const con = (cita: string, fuente = 'dani') => llamar(APROBAR, { plan_id: 'F1-a', decisiones_de_dani: [{ decision: 'd', cita, fuente }], pendientes_de_dani: [], decidido_sin_preguntar: ['nombre del parámetro'] })
  expect((await con('que sea del 5%')).deny).toMatch(/no está en lo que Dani escribió[\s\S]*quiero un descuento/)
  expect((await con('los admin pueden borrar todo', 'doc')).deny).toMatch(/no está en el Doc/)
  // lo que llega de otra sesión no son palabras de Dani
  await $.prompt.submit({ text: 'que sea del 5% para todos', origin: { kind: 'peer' } } as never)
  expect((await con('que sea del 5% para todos')).deny).toMatch(/no está en lo que Dani/)
  await llamar('AskUserQuestion', { questions: [] })
  expect((await con('5%')).result).toMatch(/aprobado/)
  expect(JSON.parse(disco[CANAL + 'w.permiso.json']!)).toEqual({ ...PLAN, estado: 'aprobado', at: 1_000 })
  expect(enviados[0]!.text).toMatch(/PLAN APROBADO · F1-a/)
  // un pedido nuevo vuelve a cerrar la edición
  expect((await llamar(ENVIAR, { tipo: 'pedido', paso: 'F2', texto: 'x', palabras_de_dani: 'quiero un descuento para todos los clientes' })).deny).toMatch(/no es lo que escribió Dani/)
  expect((await llamar(ENVIAR, { tipo: 'pedido', paso: 'F2', texto: 'x', palabras_de_dani: 'Quiero un descuento … clientes frecuentes' })).result).toMatch(/Enviado al worker/)
  expect(JSON.parse(disco[CANAL + 'w.permiso.json']!).estado).toBe('revocado')
  // el OK de Dani viaja en una respuesta solo si es lo que contestó; sin cita, la respuesta sale como siempre
  const responder = (palabras_de_dani?: string) => llamar(ENVIAR, { tipo: 'respuesta', paso: 'F2', texto: '¿leo la base? Contestó que sí', palabras_de_dani })
  expect((await responder('dale, leé producción')).deny).toMatch(/no es lo que escribió Dani/)
  expect((await responder()).result).toMatch(/Enviado/)
  expect(enviados.at(-1)!.text).not.toMatch(/el mod comprobó/)
  await $.prompt.submit({ text: 'si, dale', origin: dani } as never)
  expect((await responder('si, dale')).result).toMatch(/Enviado/)
  expect(enviados.at(-1)!.text).toMatch(/RESPUESTA · F2\n\nLo que contestó Dani[^\n]*el mod comprobó[^\n]*\n«si, dale»\n\n¿leo la base\?/)
  // tres correcciones por punto; la cuarta la frena el mod hasta que hable Dani
  const corregir = (...puntos: string[]) => llamar(ENVIAR, { tipo: 'correccion', paso: 'F2', texto: 'x', puntos })
  expect((await llamar(ENVIAR, { tipo: 'correccion', paso: 'F2', texto: 'x' })).deny).toMatch(/puntos/)
  await corregir('Nombres de tests')
  await corregir('nombres de tests', 'rollback')
  expect((await corregir('Nombres de tests')).result).toMatch(/«Nombres de tests» 3 de 3, «rollback» 1 de 3/)
  expect((await corregir('nombres de tests')).deny).toMatch(/ya van 3/)
  expect((await corregir('rollback')).result).toMatch(/Enviado/)
  await $.prompt.submit({ text: 'poné test_x', wait: false, origin: dani } as never)
  expect((await corregir('nombres de tests')).result).toMatch(/«nombres de tests» 1 de 3/)
  // un archivo autorizado al aprobar entra en la lista del plan
  const permiso = () => JSON.parse(disco[CANAL + 'w.permiso.json']!)
  const aprobar = (plan_id: string, mas: object = {}) => llamar(APROBAR, { plan_id, decisiones_de_dani: [], pendientes_de_dani: [], decidido_sin_preguntar: [], ...mas })
  disco[CANAL + 'w.permiso.json'] = JSON.stringify(PLAN)
  expect((await aprobar('F1-a', { archivos_extra: 'Makefile' })).deny).toMatch(/lista de rutas/)
  expect((await aprobar('F1-a', { archivos_extra: ['Makefile', 'a.py'] })).result).toMatch(/aprobado/)
  expect(permiso()).toEqual({ ...PLAN, estado: 'aprobado', at: 1_000, archivos: ['a.py', 'Makefile'] })
  expect(enviados.at(-1)!.text).toMatch(/Archivos sumados al plan: Makefile/)
  // un agregado no frena lo aprobado; el de otro paso, o sin cita, no pasa
  const agregar = (paso: string, palabras_de_dani = 'quiero un descuento para clientes frecuentes') => llamar(ENVIAR, { tipo: 'agregado', paso, texto: 'x', palabras_de_dani })
  expect((await agregar('F9')).deny).toMatch(/Mandalo como pedido/)
  expect((await agregar('F1', 'agregá un reporte semanal')).deny).toMatch(/no es lo que escribió Dani/)
  llega = false
  expect((await agregar('F1')).deny).toMatch(/no llegó/)
  expect(permiso().agregado).toBe(undefined)
  llega = true
  expect((await agregar('F1')).result).toMatch(/Enviado al worker/)
  expect(enviados.at(-1)!.text).toMatch(/AGREGADO · F1[\s\S]*sigue habilitado/)
  expect(permiso()).toMatchObject({ estado: 'aprobado', plan: 'F1-a', agregado: { plan: '' } })
  // el worker manda el plan de lo nuevo y sigue habilitado; al aprobarlo se suman los archivos
  const orquestador = ses
  ses = 'w'
  await $.command.run({ command: 'worker', args: '', origin: dani } as never)
  await llamar(ENVIAR, { tipo: 'plan', paso: 'F1', texto: 'lo nuevo', archivos: ['b.py'] })
  expect(enviados.at(-1)!.text).toMatch(/PLAN DEL AGREGADO · F1[\s\S]*sigue habilitado/)
  const nuevo = permiso().agregado.plan
  expect(permiso()).toMatchObject({ estado: 'aprobado', plan: 'F1-a', archivos: ['a.py', 'Makefile'], ramas: PLAN.ramas })
  ses = orquestador
  expect((await agregar('F1')).deny).toMatch(/ya mandó el plan de otro agregado/)
  // si la aprobación no llega, todo queda como estaba
  const previo = permiso()
  llega = false
  expect((await aprobar(nuevo)).deny).toMatch(/quedó sin efecto/)
  expect(permiso()).toEqual(previo)
  llega = true
  expect((await aprobar(nuevo)).result).toMatch(/aprobado/)
  expect(enviados.at(-1)!.text).toMatch(/AGREGADO APROBADO/)
  expect(permiso()).toEqual({ ...PLAN, estado: 'aprobado', plan: nuevo, at: 1_000, archivos: ['a.py', 'Makefile', 'b.py'] })
  // sin agregado, un plan nuevo del mismo paso vuelve a cerrar la edición, como siempre
  ses = 'w'
  await llamar(ENVIAR, { tipo: 'plan', paso: 'F1', texto: 'otro', archivos: ['c.py'] })
  expect(permiso()).toMatchObject({ estado: 'pendiente', archivos: ['c.py'] })
  ses = orquestador
  const canal = (await $.command.run({ command: 'canal', args: 'todo', origin: dani } as never)).text!
  expect(canal).toMatch(/✗ orquestador · rechazo F1: quiso aprobar/)
  expect(canal).toMatch(/✓ orquestador · aprobado F1: plan F1-a\n\s+vos: d \(«5%»\)\n\s+⚠ sin preguntarte: nombre del parámetro/)
  expect(canal).toMatch(/tope de correcciones en «nombres de tests»/)
  // el worker no se aprueba solo
  await $.command.run({ command: 'worker', args: 'x' } as never)
  expect((await llamar(APROBAR, { plan_id: 'F2-a', decisiones_de_dani: [], pendientes_de_dani: [], decidido_sin_preguntar: ['nombre del parámetro'] })).deny).toMatch(/los aprueba el orquestador/)
  await $.command.run({ command: 'orquestador', args: '' } as never)

  // el informe del worker llega con el control de git arriba
  ses = 'w'
  disco[CANAL + 'w.permiso.json'] = JSON.stringify({ ...PLAN, estado: 'aprobado' })
  await $.command.run({ command: 'worker', args: '' } as never)
  await llamar(ENVIAR, { tipo: 'informe', paso: 'F1', texto: 'hice a.py' })
  const informe = enviados[enviados.length - 1]!.text
  expect(informe).toMatch(/INFORME · F1\n\nCONTROL DEL MOD[\s\S]*FUERA DEL PLAN en f1: b\.py\n- Sin commitear: c\.py\n[\s\S]*hice a\.py/)

  // una corrección de un paso ya aprobado habilita los archivos que nombra, aunque el worker esté con otro
  ses = orquestador
  await llamar(ENVIAR, { tipo: 'pedido', paso: 'F3', texto: 'x', palabras_de_dani: 'quiero un descuento para clientes frecuentes' })
  const corregirCon = (paso: string, archivos: unknown) => llamar(ENVIAR, { tipo: 'correccion', paso, texto: 'arreglá el test', puntos: ['ci rojo'], archivos })
  expect((await corregirCon('F3', ['t.py'])).deny).toMatch(/ya aprobaste/)
  for (const mal of ['tests/', 'tests/*.py', '/etc/x', '../x.py']) expect((await corregirCon('F1', [mal])).deny).toMatch(/archivos exactos/)
  expect((await corregirCon('F1', 't.py')).deny).toMatch(/lista de rutas/)
  const antes = permiso()
  expect(antes).toEqual({ estado: 'revocado', plan: '', at: 1_000 })
  llega = false
  expect((await corregirCon('F1', ['t.py'])).deny).toMatch(/no llegó/)
  expect(permiso()).toEqual(antes)
  llega = true
  expect((await corregirCon('F1', ['./t.py'])).result).toMatch(/Enviado/)
  expect(enviados.at(-1)!.text).toMatch(/ya podés editar, sin mandar otro plan: t\.py\./)
  const correccion = { paso: 'F1', archivos: ['t.py'], ramas: { main: 'aaaaaaa', f1: 'bbbbbbb' } }
  expect(permiso()).toEqual({ ...antes, correccion })
  // sigue a medias aunque el worker mande el plan de lo otro; se cierra con el informe de ese paso
  ses = 'w'
  await llamar(ENVIAR, { tipo: 'plan', paso: 'F3', texto: 'x', archivos: ['z.py'] })
  expect(permiso()).toMatchObject({ estado: 'pendiente', paso: 'F3', correccion })
  disco[CANAL + 'w.permiso.json'] = JSON.stringify({ ...permiso(), correccion: { ...correccion, ramas: PLAN.ramas } })
  await llamar(ENVIAR, { tipo: 'informe', paso: 'F1', texto: 'corregido' })
  expect(enviados.at(-1)!.text).toMatch(/FUERA DEL PLAN en f1: a\.py, b\.py/)
  expect(permiso()).toMatchObject({ estado: 'pendiente', paso: 'F3', archivos: ['z.py'] })
  expect(permiso().correccion).toBe(undefined)
  // un agregado a una corrección abierta no frena ni esa corrección ni el plan aprobado de otro paso
  ses = orquestador
  const abierta = { ...PLAN, estado: 'aprobado', paso: 'F3', plan: 'F3-a', correccion }
  disco[CANAL + 'w.permiso.json'] = JSON.stringify(abierta)
  expect((await agregar('F9')).deny).toMatch(/corrección abierta/)
  llega = false
  expect((await agregar('F1')).deny).toMatch(/no llegó/)
  expect(permiso()).toEqual(abierta)
  llega = true
  expect((await agregar('F1')).result).toMatch(/Enviado al worker/)
  expect(permiso()).toEqual({ ...abierta, agregado: { plan: '', archivos: [], correccion: true } })
  ses = 'w'
  await llamar(ENVIAR, { tipo: 'plan', paso: 'F1', texto: 'lo nuevo', archivos: ['n.py'] })
  expect(enviados.at(-1)!.text).toMatch(/PLAN DEL AGREGADO · F1/)
  expect(permiso()).toMatchObject({ ...abierta, agregado: { archivos: ['n.py'], correccion: true } })
  await llamar(ENVIAR, { tipo: 'informe', paso: 'F1', texto: 'lo primero' })
  expect(permiso().correccion).toEqual(correccion)
  ses = orquestador
  const conPlan = permiso()
  llega = false
  expect((await aprobar(conPlan.agregado.plan)).deny).toMatch(/quedó sin efecto/)
  expect(permiso()).toEqual(conPlan)
  llega = true
  expect((await aprobar(conPlan.agregado.plan)).result).toMatch(/aprobado/)
  expect(permiso()).toEqual({ ...abierta, correccion: { ...correccion, archivos: ['t.py', 'n.py'] } })
  ses = 'w'
  await llamar(ENVIAR, { tipo: 'informe', paso: 'F1', texto: 'todo' })
  expect(permiso()).toEqual({ ...PLAN, estado: 'aprobado', paso: 'F3', plan: 'F3-a' })
  // también si lo demás está frenado por un pedido nuevo
  ses = orquestador
  disco[CANAL + 'w.permiso.json'] = JSON.stringify({ ...antes, correccion })
  await agregar('F1')
  ses = 'w'
  await llamar(ENVIAR, { tipo: 'plan', paso: 'F1', texto: 'lo nuevo', archivos: ['n.py'] })
  ses = orquestador
  expect((await aprobar(permiso().agregado.plan)).result).toMatch(/aprobado/)
  expect(permiso()).toEqual({ ...antes, correccion: { ...correccion, archivos: ['t.py', 'n.py'] } })
  // si ese paso es el que tiene aprobado, se suman a su lista
  disco[CANAL + 'w.permiso.json'] = JSON.stringify({ ...PLAN, estado: 'aprobado' })
  await llamar(ENVIAR, { tipo: 'correccion', paso: 'F1', texto: 'x', puntos: ['otro'], archivos: ['t.py'] })
  expect(permiso()).toEqual({ ...PLAN, estado: 'aprobado', archivos: ['a.py', 't.py'] })
  ses = 'w'

  // un paso en cola no toca lo que está en marcha; al informar, el worker lo recuerda
  ses = orquestador
  const enMarcha = { ...PLAN, estado: 'aprobado' }
  disco[CANAL + 'w.permiso.json'] = JSON.stringify(enMarcha)
  const encolar = (paso: string, palabras_de_dani?: string) => llamar(ENVIAR, { tipo: 'siguiente', paso, texto: 'x', palabras_de_dani })
  expect((await encolar('F7')).deny).toMatch(/palabras_de_dani/)
  expect((await encolar('F7', 'otra cosa que no dijo')).deny).toMatch(/no es lo que escribió Dani/)
  expect((await encolar('F1', 'quiero un descuento para clientes frecuentes')).deny).toMatch(/tiene en marcha/)
  expect((await encolar('F7', 'quiero un descuento para clientes frecuentes')).result).toMatch(/Enviado/)
  expect(enviados.at(-1)!.text).toMatch(/SIGUIENTE · F7\n\nLo que pidió Dani, textual[\s\S]*Queda en cola/)
  expect(permiso()).toEqual(enMarcha)
  // un avance sale sin cerrar el turno, y el orquestador no lo puede mandar
  expect((await llamar(ENVIAR, { tipo: 'avance', paso: 'F1', texto: 'x' })).deny).toMatch(/«avance» no/)
  ses = 'w'
  expect((await llamar(ENVIAR, { tipo: 'avance', paso: 'F1', texto: 'va la mitad' })).result).toMatch(/Seguí con lo tuyo/)
  expect(permiso()).toEqual(enMarcha)
  // el informe de otro paso no se compara con el plan aprobado
  await llamar(ENVIAR, { tipo: 'informe', paso: 'F8', texto: 'investigué' })
  expect(enviados.at(-1)!.text).toMatch(/no comparé archivos, porque el plan que tiene el worker es de F1/)
  expect(enviados.at(-1)!.text).not.toMatch(/FUERA DEL PLAN/)
  expect((await llamar(ENVIAR, { tipo: 'informe', paso: 'F1', texto: 'listo' })).result).toMatch(/Tenés en cola: F7\./)
  expect(enviados.at(-1)!.text).toMatch(/FUERA DEL PLAN/)
  // un pedido o una corrección que no llegan dejan el permiso y la cuenta como estaban
  ses = orquestador
  llega = false
  expect((await llamar(ENVIAR, { tipo: 'pedido', paso: 'F6', texto: 'x', palabras_de_dani: 'quiero un descuento para clientes frecuentes' })).deny).toMatch(/no llegó/)
  expect(permiso()).toEqual(enMarcha)
  for (let i = 0; i < 4; i++) expect((await llamar(ENVIAR, { tipo: 'correccion', paso: 'F1', texto: 'x', puntos: ['punto nuevo'] })).deny).toMatch(/no llegó/)
  llega = true
  expect((await llamar(ENVIAR, { tipo: 'correccion', paso: 'F1', texto: 'x', puntos: ['punto nuevo'] })).result).toMatch(/«punto nuevo» 1 de 3/)
  ses = 'w'

  // UI: sin la skill instalada no se exige nada; instalada, va antes de dibujar y una vez por paso
  const pantalla = { file_path: ROOT + '/web/a.templ' }
  disco[CANAL + 'w.permiso.json'] = JSON.stringify(enMarcha)
  expect((await llamar('Edit', pantalla)).deny).toBe(undefined)
  disco['/h/.claude/skills/namethatui/SKILL.md'] = 'x'
  expect((await llamar('Edit', pantalla)).deny).toMatch(/todavía no pasaste la skill namethatui/)
  expect((await llamar('Bash', { command: 'echo x > web/a.css' })).deny).toMatch(/namethatui/)
  for (const f of ['/a.py', '/tests/a.html', '/web/a.test.tsx']) expect((await llamar('Edit', { file_path: ROOT + f })).deny).toBe(undefined)
  // lo que se escribió por otro lado lo ve git al informar
  tocado = 'web/a.templ'
  const informar = (extra: object = {}) => llamar(ENVIAR, { tipo: 'informe', paso: 'F1', texto: 'listo', ...extra })
  expect((await informar({ capturas: [] })).deny).toMatch(/namethatui/)
  await llamar('Skill', { skill: 'otra' })
  expect((await llamar('Edit', pantalla)).deny).toMatch(/namethatui/)
  await llamar('Skill', { skill: 'namethatui' })
  expect((await llamar('Edit', pantalla)).deny).toBe(undefined)
  // el informe lleva capturas que existen, y el orquestador no sigue sin abrirlas
  expect((await informar()).deny).toMatch(/Mandá en capturas/)
  expect((await informar({ capturas: ['a.png'] })).deny).toMatch(/ruta completa/)
  expect((await informar({ capturas: ['/c/a.png'] })).deny).toMatch(/no existe la captura/)
  hayArchivo = 'x'
  expect((await informar({ capturas: ['/c/a.png', '/c/b.png'] })).result).toMatch(/Enviado/)
  expect(enviados.at(-1)!.text).toMatch(/Abrí con Read estas capturas/)
  ses = orquestador
  const panel = { tipo: 'correccion', paso: 'F1', texto: 'x', puntos: ['panel feo'], archivos: ['web/a.templ'] }
  await llamar('Read', { file_path: '/c/a.png' })
  for (const t of ['AskUserQuestion', APROBAR]) expect((await llamar(t, {})).deny).toMatch(/no abriste sus capturas.*: \/c\/b\.png$/)
  expect((await llamar(ENVIAR, panel)).deny).toMatch(/b\.png/)
  await llamar('Read', { file_path: '/c/b.png' })
  expect((await llamar(ENVIAR, panel)).result).toMatch(/Enviado/)
  // si le corrigen la UI, la skill va de nuevo
  ses = 'w'
  expect((await llamar('Edit', pantalla)).deny).toMatch(/namethatui/)
  await llamar('Skill', { skill: 'namethatui' })
  expect((await informar({ capturas: [] })).result).toMatch(/Enviado/)
  expect(enviados.at(-1)!.text).toMatch(/no cambia nada de lo que se ve/)
  // la sugerencia de Impeccable: una vez por proyecto, solo con UI y si no se usó ya
  const planear = async (archivos: string[]) => (await llamar(ENVIAR, { tipo: 'plan', paso: 'F9', texto: 'x', archivos }), enviados.at(-1)!.text)
  expect(await planear(['web/a.html'])).not.toMatch(/Impeccable/)
  hayArchivo = ''
  expect(await planear(['a.py'])).not.toMatch(/Impeccable/)
  // la skill pasada antes de mandar el plan vale para ese paso
  disco[CANAL + 'w.permiso.json'] = JSON.stringify({ estado: 'revocado', plan: '', at: 0 })
  await llamar('Skill', { skill: 'namethatui' })
  expect(await planear(['web/a.html'])).toMatch(/PLAN · F9[\s\S]*sugerile a Dani usar Impeccable/)
  expect(await planear(['web/a.html'])).not.toMatch(/Impeccable/)
  expect((await llamar('Edit', pantalla)).deny).toBe(undefined)
  disco[CANAL + 'w.permiso.json'] = JSON.stringify(enMarcha)

  // un script que va al servidor se lee antes de correr
  disco['/r/leer.sh'] = 'pm2 list'
  disco['/r/borrar.sh'] = 'rm -rf x'
  expect((await llamar('Bash', { command: "ssh srv 'bash -s' < /r/leer.sh" })).deny).toBe(undefined)
  expect((await llamar('Bash', { command: "ssh srv 'bash -s' < /r/borrar.sh" })).deny).toMatch(/borrar\.sh cambia algo/)
  expect((await llamar('Bash', { command: "ssh srv 'bash -s' < /r/no_esta.sh" })).deny).toMatch(/no pude leer/)

  // pausa: las dos sesiones, para todo lo que no sea mirar; la levanta solo Dani
  expect((await $.command.run({ command: 'pausa', args: '', origin: dani } as never)).text).toMatch(/las dos sesiones/)
  expect(JSON.parse(disco[CANAL + 'o.pausa.json']!).pausado).toBe(true)
  for (const t of ['Bash', 'Edit', 'Agent', ENVIAR]) expect((await llamar(t, { command: 'ls', file_path: '/x', tipo: 'informe', paso: 'F1', texto: 'x' })).deny).toMatch(/pausa/)
  expect((await llamar('Read', { file_path: '/x' })).deny).toBe(undefined)
  await $.command.run({ command: 'seguir', args: 'dale', origin: dani } as never)
  expect(JSON.parse(disco[CANAL + 'o.pausa.json']!).pausado).toBe(false)
  expect(enviados[enviados.length - 1]!.text).toMatch(/levantó la pausa\. Dijo: «dale»/)
  expect((await llamar('Bash', { command: 'ls' })).deny).toBe(undefined)
})

import { expect, mock, test } from 'claude-code/testing'
import { adviceFor, enCorreccion, delOrquestador, aliasesDePush, commitConCoautor, cuentaParaProtocolo, DOCUMENTAR, esCierre, pasosDeCierre, escriturasBash, escriturasFueraDeTmp, esPush, isEditAllowed, pasoPlan, reglas, sinProtocolo, planVigente, protocoloDeWorker } from '../hooks/register.ts'

const BASE = { started: true, disabled: false, planApproved: true, justCommitted: null }

test('adviceFor elige entre /compact y /clear', () => {
  expect(adviceFor(20, BASE, 0)).toBe(undefined)
  expect(adviceFor(70, BASE, 0)).toMatch(/\/compact/)
  expect(adviceFor(40, { ...BASE, justCommitted: 'F2' }, 0)).toMatch(/F2 commiteada.*\/clear/)
  expect(adviceFor(90, BASE, 0)).toMatch(/⚠/)
  expect(adviceFor(40, BASE, 90)).toMatch(/caché/)
  expect(adviceFor(90, { ...BASE, disabled: true }, 0)).toBe(undefined)
})

test('plan, memorias y bitácora siempre editables', () => {
  const repo = '/home/dani-h/work/control_devo'
  expect(isEditAllowed('/home/dani-h/.claude/plans/x.md', '')).toBe(true)
  expect(isEditAllowed(repo + '/sesiones/2026-10-05.md', repo)).toBe(true)
  expect(isEditAllowed(repo + '/sesiones/2026-10-05.md', repo + '/')).toBe(true)
  expect(isEditAllowed(repo + '/app/main.py', repo)).toBe(false)
  // un sesiones/ dentro del código no es la bitácora
  expect(isEditAllowed(repo + '/app/sesiones/modelo.py', repo)).toBe(false)
  // fuera de un repo, sesiones/ no habilita nada
  expect(isEditAllowed('/opt/sesiones/x.md', '')).toBe(false)
  // un temporal es libre, por Write igual que por Bash; con «..» no se escapa
  expect(isEditAllowed('/tmp/copia/tests/test_sonda.py', '/tmp/copia')).toBe(true)
  expect(isEditAllowed('/tmp/../home/dani-h/work/app/x.py', '')).toBe(false)
})

test('escriturasBash encuentra los archivos que un comando escribe', () => {
  expect(escriturasBash('sed -i s/a/b/ app/x.py')).toEqual(['app/x.py'])
  expect(escriturasBash('sudo perl -pi -e "s/a/b/" a.txt')).toEqual(['a.txt'])
  expect(escriturasBash('echo hola > a.txt && cat b >> /x/c.md')).toEqual(['a.txt', '/x/c.md'])
  expect(escriturasBash('make &> build.out')).toEqual(['build.out'])
  expect(escriturasBash('ls | tee -a log.txt')).toEqual(['log.txt'])
  expect(escriturasBash('dd if=/dev/zero of=img bs=1M count=1')).toEqual(['img'])
  expect(escriturasBash('truncate -s 0 app.log')).toEqual(['app.log'])
  expect(escriturasBash("cat <<'EOF' > app/x.py\nprint('a > b')\nEOF")).toEqual(['app/x.py'])
  // lecturas y redirecciones a descriptores no escriben archivos
  expect(escriturasBash('git log 2>&1 | head; echo x >&2')).toEqual([])
  expect(escriturasBash('git commit -m "a > b" -m \'c >> d\'')).toEqual([])
  expect(escriturasBash('sed -n 1,5p x.py; grep -r foo .')).toEqual([])
  expect(escriturasBash('diff <(ls a) <(ls b)')).toEqual([])
})

test('sin plan, los temporales son libres aunque la ruta venga en una variable', () => {
  const repo = '/home/dani-h/work/app'
  const fuera = (c: string) => escriturasFueraDeTmp(c, repo, '/home/dani-h').map(d => d.ruta)
  // el caso real: una sonda en el scratchpad
  expect(fuera("S=/tmp/claude-1000/s/1/scratchpad; mkdir -p $S/f14; cd /home/dani-h/work/otro\ncat > $S/f14/test_probe.py <<'E'\nx = 1 > 0\nE")).toEqual([])
  expect(fuera('S=/tmp/a && echo x > "$S/b c.txt" && echo y | tee ${S}/d')).toEqual([])
  expect(fuera('cd /tmp/a && echo x > b.txt')).toEqual([])
  expect(fuera('T=$(mktemp -d); echo x > $T/a')).toEqual([])
  expect(fuera('make > /dev/null 2>&1')).toEqual([])
  // el repo sigue cuidado, también con variables, cd o vueltas por /tmp
  expect(fuera('S=app; echo x > $S/main.py')).toEqual([repo + '/app/main.py'])
  expect(fuera('S=/tmp/a; S=' + repo + '; echo x > $S/main.py')).toEqual([repo + '/main.py'])
  expect(fuera('cd /tmp/a; cd ' + repo + ' && echo x > main.py')).toEqual([repo + '/main.py'])
  expect(fuera('echo x > /tmp/../home/dani-h/work/app/main.py')).toEqual([repo + '/main.py'])
  expect(fuera('echo x > ~/work/app/main.py')).toEqual([repo + '/main.py'])
  expect(fuera('sed -i s/a/b/ a.py b.py')).toEqual([repo + '/a.py', repo + '/b.py'])
  // lo que no se puede saber no pasa por temporal
  expect(escriturasFueraDeTmp('echo x > $NADIE/main.py', repo).map(d => d.exacta)).toEqual([false])
  // como hasta ahora, cp, mv, rm y mkdir no se miran
  expect(fuera('mkdir -p z; cp a b; mv b c; rm c')).toEqual([])
})

test('esCierre: cuando Dani se va, no cuando habla de cerrar otra cosa', () => {
  for (const c of [
    'cerra sesion, ya me voy', 'commitea y cerra por hoy', 'claro, y que cierre bitacora el tambien', 'cieerren todo', 'Cerrá', 'dale, cierren.', 'me voy', 'me voy a dormir',
    'hasta mañana', 'cuando el CI de verde, cerra todo de verdad', 'listo, cerramos por hoy', 'lo dejamos por hoy', 'mañana seguimos',
  ]) expect([c, esCierre(c)]).toEqual([c, true])
  for (const c of [
    'cerrá el modal al guardar', 'el botón de cerrar sesión no anda', 'me voy a fijar', 'me voy a estar ejercitando, avancen', 'cerrar_fase falló', 'seguí con lo de mañana', 'la fase cierra con un commit', '',
    'Cada uno su foto, bien el cierre. Igual valida todo por DB', 'anduvo el cierre', 'mirá los remitos sin cierre',
  ]) expect([c, esCierre(c)]).toEqual([c, false])
  // por el canal, solo con la marca
  expect(esCierre('[orquestador → worker] RESPUESTA · F1\nCIERRE DE SESIÓN: Dani se va.', true)).toBe(true)
  expect(esCierre('cerrá por hoy', true)).toBe(false)
})

test('pasosDeCierre: todos guardan y nadie pregunta; cada rol, lo suyo', () => {
  for (const rol of ['', 'sin-rol', 'worker', 'orquestador']) {
    expect(pasosDeCierre(rol)).toMatch(/Memorias/)
    expect(pasosDeCierre(rol)).toMatch(/Para retomar con Dani/)
    expect(pasosDeCierre(rol)).toMatch(/No le hagas preguntas/)
  }
  for (const rol of ['', 'sin-rol']) for (const x of [/Bitácora/, /Obsidian/, /Google Docs/, /pedirle permiso/]) expect(pasosDeCierre(rol)).toMatch(x)
  expect(pasosDeCierre('orquestador')).toMatch(/CIERRE DE SESIÓN/)
  expect(pasosDeCierre('orquestador')).not.toMatch(/commiteala/)
  expect(pasosDeCierre('worker')).toMatch(/los actualiza el orquestador/)
})

test('Obsidian se puede escribir sin plan, menos Credenciales', () => {
  expect(isEditAllowed('/home/dani-h/ob_mint/Diario/2026-12-29.md', '')).toBe(true)
  expect(isEditAllowed('/home/dani-h/ob_mint/Credenciales/x.md', '')).toBe(false)
  expect(isEditAllowed('/home/dani-h/ob_mint/../work/app/x.py', '')).toBe(false)
})

test('esPush: escribir unas instrucciones con git push no es pushear; correrlas sí', () => {
  const doc = "cat > pasos.md <<'E'\n1. Subir la rama:\ngit push origin main\nE\n"
  expect(esPush(doc)).toBe(false)
  expect(esPush(doc + 'python3 armar.py && ls')).toBe(false)
  expect(esPush("python3 - <<'E'\nt = '''\ngh pr create --fill\n'''\nE")).toBe(false)
  for (const c of [
    doc + 'git push', "bash <<'E'\ngit push\nE", "ssh srv <<E\ngit push\nE", "cat > x.sh <<'E'\ngit push\nE\nbash x.sh", "cat > x <<'E'\ngit push\nE\nchmod +x x && ./x",
    "cat > x <<'E'\ngit push\nE\n. x", "cat > x <<'E'\ngit push\nE\nsource x", 'cat > x <<E\n$(\ngit push)\nE', "cat <<'E' | sh\ngit push\nE", "cat > /tmp/x <<'E'\ngit push\nE\n/tmp/x",
  ]) expect([c, esPush(c)]).toEqual([c, true])
})

test('esPush: buscar «git push» o nombrarlo en un commit no es pushear', () => {
  for (const c of [
    'grep -E "pull|git push" notas.md', "grep -n 'merge|git push' x.md", 'LC_ALL=C rg "a|git push" .', 'cd x && grep -rn "(git push)" . | head', 'git commit -m "docs: (git push) lo hace la persona"',
    'git -C ../wt log --grep "x; git push"', "grep 'a' x # no es git push", 'git grep "a|gh pr create"',
  ]) expect([c, esPush(c)]).toEqual([c, false])
  for (const c of [
    'grep "x" a; git push', 'grep "a|b" x && git push', 'grep "$(git push)" x', 'bash -c "x; grep a" ; git push "origin"', "bash -c 'ls; git push'", 'echo "a" | grep "a" | git push',
    "grep 'sin cerrar x; git push", "grep $'a\\'' x; git push '", 'git commit -m "x" && git push', 'git commit -m "x"\ngit push', "grep \\' x; git push; echo \\'",
  ]) expect([c, esPush(c)]).toEqual([c, true])
})

test('esPush y commitConCoautor reconocen el comando git', () => {
  expect(esPush('git push')).toBe(true)
  expect(esPush('git add a && git push origin main')).toBe(true)
  expect(esPush('git -C ../wt push origin main')).toBe(true)
  expect(esPush('git -c core.x=y --no-pager push -f')).toBe(true)
  expect(esPush('git commit -m "no push todavía"')).toBe(false)
  expect(esPush('git merge feature')).toBe(false)
  expect(esPush('git stash push -m x')).toBe(false)
  // alias de git que pushean
  expect(aliasesDePush('alias.p push\nalias.st status\nalias.sube !git add -A && git push origin HEAD')).toEqual(['p', 'sube'])
  expect(esPush('git p', ['p'])).toBe(true)
  expect(esPush('git -C x sube', ['p', 'sube'])).toBe(true)
  expect(esPush('git pull', ['p'])).toBe(false)
  expect(esPush('git p', [])).toBe(false)
  // gh que escribe en el remoto
  expect(esPush('gh pr create --fill')).toBe(true)
  expect(esPush('git add . && gh pr merge 12 --squash')).toBe(true)
  expect(esPush('gh repo sync')).toBe(true)
  expect(esPush('gh release create v1')).toBe(true)
  expect(esPush('gh repo create mods --public --source . --push')).toBe(true)
  expect(esPush('gh repo create mods --public')).toBe(false)
  expect(esPush('gh pr view 12; gh api user; gh pr list')).toBe(false)
  expect(commitConCoautor('git commit -m "t" -m "d\n\nCo-Authored-By: X <x@y>"')).toBe(true)
  expect(commitConCoautor('git commit -m t --trailer "co-authored-by: X <x@y>"')).toBe(true)
  expect(commitConCoautor('git -C ../wt commit -F - <<EOF\nt\n\nCo-authored-by: X\nEOF')).toBe(true)
  expect(commitConCoautor('git commit -m "t" -m "d"')).toBe(false)
  expect(commitConCoautor('grep -ri co-authored-by .')).toBe(false)
})

test('flujo completo: protocolo, plan, commit propio, sin push ni Co-Authored-By', async ($, on) => {
  const reloj = mock.clock(on, { now: 1_000_000 })
  mock.store(on)
  // `git log -50 --format=%H %ct` y `git status --porcelain` del repo
  let commit = ''
  let sucio = ''
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('session.cwd', () => ({ value: '/home/dani-h/work/control_devo' }))
  on('process.run', (_$, e) => {
    const argv = (e as unknown as { argv: string[] }).argv.join(' ')
    const out = argv.includes('show-toplevel') ? '/home/dani-h/work/control_devo'
      : argv.includes('sesiones') ? 'sesiones/2026-10-02.md'
      : argv.includes('Proyectos') ? '/home/dani-h/ob_mint/Proyectos/Devos_App.md'
      : argv.includes('--get-regexp') ? 'alias.p push\nalias.st status'
      : argv.includes(' show -s ') ? (ref => /^HEAD~\d$/.test(ref) ? commit.split('\n')[Number(ref.slice(5))]! : (commit.split('\n').find(l => l.startsWith(ref)) ?? ''))(argv.split(' ').pop()!.replace('^{commit}', ''))
      : argv.includes(' log -50') ? commit
      : argv.includes('--porcelain') ? sucio
      : ''
    return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.register', () => ({ value: undefined }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text, context: e.context }))
  on('command.run', () => ({ text: 'x' }))
  on('tool.call', () => ({ result: 'ok' }))
  await $.session.start({ cwd: '/home/dani-h/work/control_devo', surface: 'terminal', isInteractive: true })
  const deny = async (input: unknown) => ((await $.tool.call(input as never)) as { deny?: string }).deny

  // El primer mensaje lleva el protocolo con la bitácora y la nota de Obsidian
  const first = await $.prompt.submit({ text: 'buen día', wait: false, origin: { kind: 'composer' } } as never)
  const ctx = (first as { context?: string[] }).context?.join('\n') ?? ''
  expect(ctx).toMatch(/EnterPlanMode/)
  expect(ctx).toMatch(/sesiones\/2026-10-02\.md/)
  expect(ctx).toMatch(/Devos_App\.md/)
  expect(ctx).toMatch(/NUNCA leas la carpeta Credenciales/)
  expect(ctx).toMatch(/cada una con su commit/)
  // El segundo, no
  const second = await $.prompt.submit({ text: 'otra cosa', wait: false, origin: { kind: 'composer' } } as never)
  expect((second as { context?: string[] }).context ?? []).toEqual([])

  // Sin plan aprobado, no se edita código
  const edit = { tool: 'Edit', file_path: '/home/dani-h/work/control_devo/app/x.py', old_string: 'a', new_string: 'b' }
  expect(await deny(edit)).toMatch(/plan aprobado/)
  // Tampoco por Bash; /tmp, /dev y la bitácora sí
  expect(await deny({ tool: 'Bash', command: 'sed -i s/a/b/ app/x.py' })).toMatch(/plan aprobado.*app\/x\.py/)
  expect(await deny({ tool: 'Bash', command: "S=/tmp/claude/sp; mkdir -p $S/f; cat > $S/f/sonda.py <<'E'\nx\nE" })).toBe(undefined)
  expect(await deny({ tool: 'Bash', command: 'S=app; echo x > $S/x.py' })).toMatch(/plan aprobado.*\$S\/x\.py/)
  expect(await deny({ tool: 'Bash', command: 'echo x > $NADIE/x.py' })).toMatch(/ruta completa/)
  expect(await deny({ tool: 'Bash', command: "cat <<'EOF' > app/x.py\nx\nEOF" })).toMatch(/plan aprobado/)
  expect(await deny({ tool: 'Bash', command: 'ls > /tmp/x; git status 2>/dev/null' })).toBe(undefined)
  expect(await deny({ tool: 'Bash', command: 'echo nota >> sesiones/2026-10-16.md' })).toBe(undefined)
  expect(await deny({ tool: 'Bash', command: 'git log --format="%h > %s"' })).toBe(undefined)
  // la bitácora del repo sí; un sesiones/ del código, no
  expect(await deny({ tool: 'Write', file_path: '/home/dani-h/work/control_devo/sesiones/2026-10-16.md', content: '' })).toBe(undefined)
  expect(await deny({ tool: 'Write', file_path: '/home/dani-h/work/control_devo/app/sesiones/m.py', content: '' })).toMatch(/plan aprobado/)
  await $.tool.call({ tool: 'ExitPlanMode' } as never)
  expect(await deny(edit)).toBe(undefined)
  expect(await deny({ tool: 'Bash', command: 'sed -i s/a/b/ app/x.py' })).toBe(undefined)
  // Volver a modo plan pide un plan nuevo
  await $.tool.call({ tool: 'EnterPlanMode' } as never)
  expect(await deny(edit)).toMatch(/plan aprobado/)
  await $.tool.call({ tool: 'ExitPlanMode' } as never)
  expect(await deny(edit)).toBe(undefined)

  // Claude commitea y mergea; Co-Authored-By y push, no
  expect(await deny({ tool: 'Bash', command: 'git add x && git commit -m "fix(x): t" -m "d"' })).toBe(undefined)
  expect(await deny({ tool: 'Bash', command: 'git merge feature' })).toBe(undefined)
  expect(await deny({ tool: 'Bash', command: 'git commit -m "t" -m "d\n\nCo-Authored-By: Claude <noreply@anthropic.com>"' })).toMatch(/sin Co-Authored-By/)
  expect(await deny({ tool: 'Bash', command: 'git -C ../wt push origin main' })).toMatch(/los push .* los hace Dani/)
  expect(await deny({ tool: 'Bash', command: 'git p' })).toMatch(/los hace Dani/)
  expect(await deny({ tool: 'Bash', command: 'gh pr create --fill' })).toMatch(/los hace Dani/)
  expect(await deny({ tool: 'Bash', command: 'git st' })).toBe(undefined)

  // cerrar_fase pide un commit posterior al cierre anterior (la sesión arrancó en t=1000 s)
  const cerrar = (input: Record<string, string>) => $.tool.call({ tool: 'mcp__flujo-work__cerrar_fase', resumen: 'r', ...input } as never) as Promise<{ deny?: string; result?: unknown }>
  await reloj.advance(10_000)
  // vacía o a medias no registra nada
  const vacia = (await $.tool.call({ tool: 'mcp__flujo-work__cerrar_fase' } as never)) as { deny?: string }
  expect(vacia.deny).toMatch(/falta fase y resumen/)
  expect((await cerrar({ fase: 'F1', resumen: ' ' })).deny).toMatch(/falta resumen/)
  commit = 'abc1234 999'
  expect((await cerrar({ fase: 'F1' })).deny).toMatch(/F1 sin cerrar: no veo un commit nuevo en \/home\/dani-h\/work\/control_devo/)
  commit = 'abc1234 1001'
  sucio = ' M app/x.py'
  expect(String((await cerrar({ fase: 'F1' })).result)).toMatch(/F1 registrada \(commit abc1234; ojo: quedaron cambios sin commitear/)
  expect(await deny({ tool: 'Write', file_path: '/home/dani-h/work/control_devo/app/y.py', content: '' })).toBe(undefined)
  // el mismo commit no cierra la fase siguiente; sin_commit sí, con su motivo
  sucio = ''
  expect((await cerrar({ fase: 'F2' })).deny).toMatch(/F2 sin cerrar/)
  expect(String((await cerrar({ fase: 'F2', sin_commit: 'el mod no tiene git' })).result)).toMatch(/F2 registrada \(sin commit: el mod no tiene git\)/)
  commit = 'def5678 1020\nabc1234 1001'
  expect(String((await cerrar({ fase: 'F3', repo: '/home/dani-h/work/otro' })).result)).toMatch(/F3 registrada \(commit def5678\)/)
  // dos fases commiteadas antes de cerrar: cada una con el suyo, aunque la segunda se cierre después
  commit = '2222222f 1022\n1111111f 1021\ndef5678 1020\nabc1234 1001\n9999999 900'
  expect((await cerrar({ fase: 'F4', commit: '--output=x' })).deny).toMatch(/no encuentro el commit --output=x/)
  expect((await cerrar({ fase: 'F4', commit: '3333333' })).deny).toMatch(/no encuentro el commit 3333333/)
  expect((await cerrar({ fase: 'F4', commit: 'def5678' })).deny).toMatch(/ya cerró otra fase/)
  expect((await cerrar({ fase: 'F4', commit: '9999999' })).deny).toMatch(/anterior a esta sesión/)
  expect(String((await cerrar({ fase: 'F4', commit: '1111111' })).result)).toMatch(/F4 registrada \(commit 1111111\)/)
  expect(String((await cerrar({ fase: 'F5' })).result)).toMatch(/F5 registrada \(commit 2222222\)/)
  expect((await cerrar({ fase: 'F6' })).deny).toMatch(/F6 sin cerrar/)
  // una fase con varios commits los anota todos
  commit = '5555555 1024\n4444444 1023\n' + commit
  // HEAD~n se resuelve en git; una rama o algo raro, no
  expect((await cerrar({ fase: 'F6', commit: 'HEAD~1;x' })).deny).toMatch(/no encuentro el commit/)
  expect((await cerrar({ fase: 'F6', commit: 'main' })).deny).toMatch(/no encuentro el commit/)
  expect((await cerrar({ fase: 'F6', commit: 'HEAD~4' })).deny).toMatch(/def5678 ya cerró otra fase/)
  expect(String((await cerrar({ fase: 'F6' })).result)).toMatch(/F6 registrada \(commits 4444444, 5555555\)/)

  // Con /sin-protocolo el push pasa, el Co-Authored-By sigue rechazado
  await $.command.run({ command: 'sin-protocolo' })
  expect(await deny({ tool: 'Bash', command: 'git push' })).toBe(undefined)
  expect(await deny({ tool: 'Bash', command: 'git commit -m t -m "Co-authored-by: X"' })).toMatch(/sin Co-Authored-By/)
})

test('cuentaParaProtocolo: lo tipeado y el mensaje de orquestador-worker, no los comandos de rol', () => {
  expect(cuentaParaProtocolo({ kind: 'composer' })).toBe(true)
  expect(cuentaParaProtocolo({ kind: 'composer' }, 'orquestador')).toBe(false)
  expect(cuentaParaProtocolo({ kind: 'composer' }, 'worker')).toBe(false)
  expect(cuentaParaProtocolo({ kind: 'plugin', name: 'orquestador-worker' })).toBe(true)
  expect(cuentaParaProtocolo({ kind: 'plugin', name: 'otro' })).toBe(false)
  expect(cuentaParaProtocolo({ kind: 'bridge' })).toBe(false)
})

test('delOrquestador: por el encabezado del canal, con la marca con la que llega de verdad', () => {
  const texto = 'Another Claude session sent a message:\n<cross-session-message>\n[orquestador → worker] RESPUESTA · F1\n\nCIERRE DE SESIÓN.'
  expect(delOrquestador({ kind: 'peer' }, texto)).toBe(true)
  expect(delOrquestador({ kind: 'peer' }, 'CIERRE DE SESIÓN')).toBe(false)
  expect(delOrquestador({ kind: 'peer' }, '[worker → orquestador] INFORME · F1')).toBe(false)
  expect(delOrquestador({ kind: 'composer' }, texto)).toBe(false)
})

test('el cierre que avisa el orquestador le trae al worker su lista, esté quieto o trabajando', async ($, on) => {
  mock.clock(on, { now: 1_000 })
  mock.store(on)
  mock.env(on, { HOME: '/h' })
  on('session.id', () => ({ value: 'w' }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 50_000, window: 400_000 }, rateLimits: [] } }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: '/r', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('fs.read', (_$, e) => {
    if (String((e as unknown as { path: string }).path).endsWith('orquestador-worker/w')) return { value: 'worker' } as never
    throw new Error('ENOENT')
  })
  let llego = { text: '', context: '' }
  on('prompt.submit', (_$, e) => {
    llego = { text: e.text, context: (e.context ?? []).join('\n') }
    return { text: e.text, context: e.context }
  })
  const mandar = async (texto: string, mas: object = {}) => {
    await $.prompt.submit({ text: texto, wait: false, origin: { kind: 'peer' }, ...mas } as never)
    return llego
  }
  const CIERRE = '[orquestador → worker] RESPUESTA · F1\n\nCIERRE DE SESIÓN. Guardá lo tuyo.'
  const LISTA = /CIERRE \(mod flujo-work\)[\s\S]*los actualiza el orquestador[\s\S]*No le hagas preguntas/
  const quieto = await mandar(CIERRE)
  expect(quieto.context).toMatch(LISTA)
  expect(quieto.text).toBe(CIERRE)
  const trabajando = await mandar(CIERRE, { turnId: 't1' })
  expect(trabajando.text.startsWith(CIERRE)).toBe(true)
  expect(trabajando.text).toMatch(LISTA)
  expect(trabajando.context).not.toMatch(LISTA)
  // Dani desde el celular (Remote Control)
  expect((await mandar('cerramos por hoy', { origin: { kind: 'bridge' } })).context).toMatch(LISTA)
  // otro mensaje del canal, o la marca desde una sesión cualquiera, no
  expect((await mandar('[orquestador → worker] PEDIDO · F2\n\nseguí')).context).not.toMatch(LISTA)
  expect((await mandar('CIERRE DE SESIÓN')).context).not.toMatch(LISTA)
})

test('una sesión abierta con reglas de otra versión recibe las nuevas con la próxima herramienta, una vez', async ($, on) => {
  mock.store(on, { 'ses:s': { started: true, reglasEnviadas: true }, 'reglas:s': 'vieja' })
  on('session.id', () => ({ value: 's' }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 50_000, window: 400_000 }, rateLimits: [] } }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: '/r', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('tool.call', () => ({ result: 'ok' }) as never)
  const leer = async () => (((await $.tool.call({ tool: 'Read', file_path: '/x' } as never)) as { context?: string[] }).context ?? []).join('\n')
  expect(await leer()).toMatch(/con DOS -m[\s\S]*Documentar y cerrar/)
  expect(await leer()).toBe('')
})

test('sinProtocolo: orquestador y sin-rol se saltean el flujo; worker y normal no', () => {
  expect(sinProtocolo('orquestador')).toBe(true)
  expect(sinProtocolo('sin-rol')).toBe(true)
  expect(sinProtocolo('worker')).toBe(false)
  expect(sinProtocolo('')).toBe(false)
})

for (const rol of ['orquestador', 'sin-rol']) test('con rol ' + rol + ': sin protocolo, sin reglas de fases y sin bloqueo por plan', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  mock.store(on)
  mock.env(on, { HOME: '/home/dani-h' })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's9' }))
  on('session.cwd', () => ({ value: '/home/dani-h/work/coresa_core' }))
  on('fs.read', (_$, e) => {
    if (String((e as unknown as { path: string }).path) === '/home/dani-h/.claude/state/orquestador-worker/s9') return { value: rol } as never
    throw new Error('ENOENT')
  })
  on('process.run', (_$, e) => {
    const argv = (e as unknown as { argv: string[] }).argv.join(' ')
    const out = argv.includes('show-toplevel') ? '/home/dani-h/work/coresa_core' : ''
    return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.register', () => ({ value: undefined }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text, context: e.context }))
  on('tool.call', () => ({ result: 'ok' }))
  await $.session.start({ cwd: '/home/dani-h/work/coresa_core', surface: 'terminal', isInteractive: true })
  const deny = async (input: unknown) => ((await $.tool.call(input as never)) as { deny?: string }).deny

  const first = await $.prompt.submit({ text: 'hola', wait: false, origin: { kind: 'composer' } } as never)
  // Lo único que recibe es la regla de documentar, una vez
  expect((first as { context?: string[] }).context ?? []).toEqual([DOCUMENTAR])
  const enviar = async (text: string) => ((await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } } as never)) as { context?: string[] }).context ?? []
  expect(await enviar('seguí')).toEqual([])
  expect(await enviar('cerrá sesión, ya me voy')).toEqual([pasosDeCierre(rol)])
  expect(await deny({ tool: 'Write', file_path: '/home/dani-h/work/coresa_core/auditoria/docs_google/plan.md', content: '' })).toBe(undefined)
  expect(await deny({ tool: 'Bash', command: 'mv auditoria/docs_google/plan.md auditoria/docs_google/historial/p.md > /dev/null' })).toBe(undefined)
  // push y Co-Authored-By siguen bloqueados
  expect(await deny({ tool: 'Bash', command: 'git push' })).toMatch(/los hace Dani/)
  expect(await deny({ tool: 'Bash', command: 'git commit -m t -m "Co-authored-by: X"' })).toMatch(/sin Co-Authored-By/)
})

test('pasoPlan y reglas: commit por fase solo dentro de un repo git', () => {
  expect(pasoPlan(true)).toMatch(/cada una con su commit/)
  expect(pasoPlan(false)).not.toMatch(/cada una con su commit/)
  expect(pasoPlan(false)).toMatch(/NO es un repo git.*sin commit/)
  expect(pasoPlan(false)).toMatch(/no hagas git init/)
  expect(reglas(true)).toMatch(/commiteala vos/)
  expect(reglas(false)).not.toMatch(/commiteala vos|git commit -m/)
  expect(reglas(false)).toMatch(/sin_commit="no es repo git"/)
})

test('fuera de un repo git: el protocolo no pide commits', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  mock.store(on)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's7' }))
  on('session.cwd', () => ({ value: '/home/dani-h/work/consultas-sap-wms' }))
  on('process.run', (_$, e) => {
    const argv = (e as unknown as { argv: string[] }).argv.join(' ')
    // git rev-parse falla: no es un repo
    if (argv.includes('show-toplevel')) return { value: { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository', isStdoutTruncated: false, isStderrTruncated: false } }
    const out = argv.includes('sesiones') ? 'sesiones/2026-11-06_x.md' : ''
    return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.register', () => ({ value: undefined }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text, context: e.context }))
  on('tool.call', () => ({ result: 'ok' }))
  await $.session.start({ cwd: '/home/dani-h/work/consultas-sap-wms', surface: 'terminal', isInteractive: true })

  const first = await $.prompt.submit({ text: 'hola', wait: false, origin: { kind: 'composer' } } as never)
  const ctx = (first as { context?: string[] }).context?.join('\n') ?? ''
  expect(ctx).toMatch(/EnterPlanMode/)
  expect(ctx).toMatch(/consultas-sap-wms/)
  expect(ctx).toMatch(/NO es un repo git/)
  expect(ctx).not.toMatch(/cada una con su commit/)
  expect(ctx).toMatch(/Flujo de trabajo de Dani/)
  expect(ctx).not.toMatch(/commiteala vos/)
  // cerrar_fase sin commit pasa
  const r = (await $.tool.call({ tool: 'mcp__flujo-work__cerrar_fase', fase: 'F1', resumen: 'x', sin_commit: 'no es repo git' } as never)) as { result?: string }
  expect(String(r.result)).toMatch(/F1 registrada \(sin commit: no es repo git\)/)
})

test('planVigente: en un worker decide lo más nuevo, el permiso del orquestador o Dani', () => {
  const p = (estado: string, at: number) => ({ estado, plan: 'F1-a', at })
  expect(planVigente({ planApproved: false, planAprobadoEn: 0 }, null)).toBe(false)
  expect(planVigente({ planApproved: false, planAprobadoEn: 0 }, p('aprobado', 5))).toBe(true)
  expect(planVigente({ planApproved: false, planAprobadoEn: 0 }, p('pendiente', 5))).toBe(false)
  expect(planVigente({ planApproved: true, planAprobadoEn: 3 }, p('revocado', 5))).toBe(false)
  expect(planVigente({ planApproved: true, planAprobadoEn: 9 }, p('revocado', 5))).toBe(true)
})

test('protocoloDeWorker: el plan va por el canal, no por el modo plan', () => {
  const t = protocoloDeWorker('0. Llamá a EnterPlanMode YA\n6. preguntale a Dani\n' + pasoPlan(true))
  expect(t).not.toMatch(/EnterPlanMode YA|preguntale a Dani|Presentá el plan con ExitPlanMode/)
  expect(t).toMatch(/7\. Mandale el plan al orquestador con mcp__orquestador-worker__enviar/)
})

test('las reglas van una vez por sesión, vuelven tras compactar y tras /clear, y el cierre sobrevive', async ($, on) => {
  const reloj = mock.clock(on, { now: 1_000_000 })
  mock.store(on)
  let id = 'a'
  let tokens = 50_000
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: id }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens, window: 200_000 }, rateLimits: [] } }) as never)
  on('process.run', (_$, e) => {
    const argv = (e as unknown as { argv: string[] }).argv.join(' ')
    const stdout = argv.includes('show-toplevel') ? '/r' : argv.includes('log -50') ? 'abc 1005' : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.register', () => ({ value: undefined }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text, context: e.context }))
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  const ctx = async () => (((await $.prompt.submit({ text: 'x', wait: false, origin: { kind: 'composer' } } as never)) as { context?: string[] }).context ?? []).join('\n')
  const primero = await ctx()
  expect(primero).toMatch(/PROTOCOLO DE ARRANQUE/)
  expect(primero).toMatch(/con DOS -m/)
  expect(await ctx()).toBe('')
  tokens = 20_000
  const compactado = await ctx()
  expect(compactado).toMatch(/con DOS -m/)
  expect(compactado).not.toMatch(/PROTOCOLO/)
  // /clear: id nuevo; el commit de t=1005 s, hecho antes, todavía cierra la fase
  await reloj.advance(60_000)
  id = 'b'
  expect(await ctx()).toMatch(/PROTOCOLO DE ARRANQUE[\s\S]*con DOS -m/)
  const r = (await $.tool.call({ tool: 'mcp__flujo-work__cerrar_fase', fase: 'F1', resumen: 'r' } as never)) as { result?: string }
  expect(String(r.result)).toMatch(/F1 registrada \(commit abc/)
})

test('una corrección habilita solo los archivos que nombra', () => {
  const p = { estado: 'revocado', plan: '', at: 0, correccion: { archivos: ['tests/a.py'] } }
  expect(enCorreccion(p, '/r-f1/tests/a.py', '/r-f1')).toBe(true)
  expect(enCorreccion(p, '/r-f1/tests/../tests/a.py', '/r-f1/')).toBe(true)
  for (const [ruta, root] of [['/r-f1/tests/b.py', '/r-f1'], ['/r-f1/tests/a.py/x', '/r-f1'], ['/otro/tests/a.py', '/r-f1'], ['/tests/a.py', '']] as const) expect(enCorreccion(p, ruta, root)).toBe(false)
  expect(enCorreccion({ ...p, correccion: undefined }, '/r-f1/tests/a.py', '/r-f1')).toBe(false)
  expect(enCorreccion(null, '/r-f1/tests/a.py', '/r-f1')).toBe(false)
})

test('worker sin plan: edita lo de la corrección, por Edit y por Bash, y nada más; las reglas vuelven con una herramienta', async ($, on) => {
  mock.clock(on, { now: 1_000 })
  mock.store(on)
  mock.env(on, { HOME: '/h' })
  let tokens = 50_000
  let rol = 'worker'
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'w' }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens, window: 400_000 }, rateLimits: [] } }) as never)
  on('process.run', (_$, e) => ({ value: { exitCode: 0, stdout: (e as unknown as { argv: string[] }).argv.includes('--show-toplevel') ? '/r' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('fs.read', (_$, e) => {
    const path = String((e as unknown as { path: string }).path)
    if (path.endsWith('orquestador-worker/w')) return { value: rol } as never
    if (path.endsWith('w.permiso.json')) return { value: JSON.stringify({ estado: 'revocado', plan: '', at: 0, correccion: { paso: 'F1', archivos: ['a.py'], ramas: {} } }) } as never
    throw new Error('ENOENT')
  })
  on('tool.register', () => ({ value: undefined }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text, context: e.context }))
  on('tool.call', () => ({ result: 'ok' }) as never)
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  const llamar = async (input: object) => (await $.tool.call(input as never)) as { deny?: string; context?: string[] }
  const editar = async (file_path: string) => (await llamar({ tool: 'Edit', file_path, old_string: 'a', new_string: 'b' })).deny
  expect(await editar('/r/a.py')).toBe(undefined)
  expect(await editar('/r/b.py')).toMatch(/flujo-work/)
  expect((await llamar({ tool: 'Bash', command: 'sed -i s/x/y/ a.py' })).deny).toBe(undefined)
  expect((await llamar({ tool: 'Bash', command: 'sed -i s/x/y/ a.py b.py' })).deny).toMatch(/b\.py/)
  rol = ''
  expect(await editar('/r/a.py')).toMatch(/flujo-work/)
  rol = 'worker'

  await $.prompt.submit({ text: 'x', wait: false, origin: { kind: 'composer' } } as never)
  tokens = 355_000
  expect((await llamar({ tool: 'Read', file_path: '/x' })).context).toBe(undefined)
  tokens = 120_000
  expect((await llamar({ tool: 'Read', file_path: '/x' })).context!.join('\n')).toMatch(/con DOS -m[\s\S]*Documentar y cerrar/)
  expect((await llamar({ tool: 'Read', file_path: '/x' })).context).toBe(undefined)
})

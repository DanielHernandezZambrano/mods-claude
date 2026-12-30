import { expect, mock, test } from 'claude-code/testing'
import { armarPrompt, bloqueo, edicionPermitida, escriturasBash, gitQueEscribe, parseEquipo } from '../hooks/register.ts'
import { seCompacto } from '../hooks/contexto.ts'

const ROOT = '/home/dani-h/work/coresa_core'
const COPIAS = 'auditoria/docs_google'

test('parseEquipo lee el frontmatter y usa valores por defecto', () => {
  const e = parseEquipo('---\nproyecto: Coresa Core\ncopias: ./auditoria/docs_google/\nrama_base: staging\n---\n# Coresa Core\n\nDocs: X')
  expect(e.proyecto).toBe('Coresa Core')
  expect(e.copias).toBe('auditoria/docs_google')
  expect(e.ramaBase).toBe('staging')
  expect(e.texto).toMatch(/^# Coresa Core/)
  const sin = parseEquipo('# Mi Proyecto\n\nnotas')
  expect(sin.proyecto).toBe('Mi Proyecto')
  expect(sin.copias).toBe('auditoria/docs_google')
  expect(sin.ramaBase).toBe('main')
})

test('armarPrompt junta la plantilla con la config, o avisa que falta', () => {
  const p = armarPrompt('orquestador', 'PLANTILLA', parseEquipo('---\nproyecto: P\n---\nDoc del plan: abc'), ROOT)
  expect(p).toMatch(/^PLANTILLA/)
  expect(p).toMatch(/Carpeta de copias de los Docs: \/home\/dani-h\/work\/coresa_core\/auditoria\/docs_google\//)
  expect(p).toMatch(/Doc del plan: abc/)
  expect(p).toMatch(/🎼 Orquestador/)
  expect(armarPrompt('worker', 'W', null, ROOT)).toMatch(/FALTA \/home\/dani-h\/work\/coresa_core\/\.claude\/equipo\.md/)
})

test('edicionPermitida: el orquestador solo en las copias, el worker en todo menos las copias', () => {
  const copia = ROOT + '/auditoria/docs_google/plan.md'
  const codigo = ROOT + '/cmd/app/main.go'
  expect(edicionPermitida('orquestador', copia, ROOT, COPIAS)).toBe(true)
  expect(edicionPermitida('orquestador', ROOT + '/auditoria/docs_google/historial/plan_2026-11-02.md', ROOT, COPIAS)).toBe(true)
  expect(edicionPermitida('orquestador', codigo, ROOT, COPIAS)).toBe(false)
  expect(edicionPermitida('orquestador', ROOT + '/sesiones/2026-11-02.md', ROOT, COPIAS)).toBe(false)
  expect(edicionPermitida('orquestador', ROOT + '/auditoria/docs_google_falso.md', ROOT, COPIAS)).toBe(false)
  expect(edicionPermitida('worker', codigo, ROOT, COPIAS)).toBe(true)
  expect(edicionPermitida('worker', copia, ROOT, COPIAS)).toBe(false)
  // plan de modo plan y memorias, siempre
  expect(edicionPermitida('orquestador', '/home/dani-h/.claude/plans/x.md', ROOT, COPIAS)).toBe(true)
  expect(edicionPermitida('orquestador', '/home/dani-h/.claude/projects/p/memory/m.md', ROOT, COPIAS)).toBe(true)
  // .claude/ del repo no es «propio»
  expect(edicionPermitida('orquestador', ROOT + '/.claude/equipo.md', ROOT, COPIAS)).toBe(false)
})

test('gitQueEscribe separa lectura de escritura', () => {
  for (const c of ['git status', 'git log --oneline -5', 'git diff main', 'git show origin/main:CLAUDE.md', 'git fetch', 'git branch -a', 'git -C ../x log']) {
    expect(gitQueEscribe(c)).toBe(false)
  }
  for (const c of ['git commit -m x', 'git checkout main', 'git switch -c e1', 'git merge x', 'git stash', 'git -C ../wt reset --hard', 'git add .', 'git pull', 'git branch -D vieja', 'cd x && git rebase main', 'git worktree add ../w']) {
    expect(gitQueEscribe(c)).toBe(true)
  }
})

test('escriturasBash ve redirecciones y operandos de cp, mv, rm', () => {
  expect(escriturasBash('echo x > a.md')).toEqual(['a.md'])
  expect(escriturasBash('mv auditoria/docs_google/plan.md auditoria/docs_google/historial/p.md')).toEqual(['auditoria/docs_google/plan.md', 'auditoria/docs_google/historial/p.md'])
  expect(escriturasBash('cp CLAUDE.md /tmp/x')).toEqual(['/tmp/x'])
  expect(escriturasBash('rm -rf app/ && mkdir -p z')).toEqual(['app/', 'z'])
  expect(escriturasBash('git log 2>&1 | head; grep -r "a > b" .')).toEqual([])
})

test('bloqueo por rol', () => {
  const b = (rol: 'orquestador' | 'worker', e: Record<string, string>) => bloqueo(rol, e as never, ROOT, ROOT, COPIAS)
  // orquestador
  expect(b('orquestador', { tool: 'Edit', file_path: ROOT + '/CLAUDE.md' })).toMatch(/no edita el repo/)
  expect(b('orquestador', { tool: 'Write', file_path: 'auditoria/docs_google/plan.md' })).toBe(undefined)
  expect(b('orquestador', { tool: 'Bash', command: 'git commit -m x' })).toMatch(/no cambia ramas/)
  expect(b('orquestador', { tool: 'Bash', command: 'git log --oneline && git diff' })).toBe(undefined)
  expect(b('orquestador', { tool: 'Bash', command: 'sed -i s/a/b/ cmd/main.go' })).toMatch(/lo hace el worker[\s\S]*solo escribe en/)
  expect(b('orquestador', { tool: 'Bash', command: 'mkdir -p auditoria/docs_google/historial && mv auditoria/docs_google/plan.md auditoria/docs_google/historial/plan_2026-11-02.md' })).toBe(undefined)
  expect(b('orquestador', { tool: 'mcp__claude_ai_Google_Docs__update_doc' })).toBe(undefined)
  // worker
  expect(b('worker', { tool: 'Edit', file_path: ROOT + '/cmd/main.go' })).toBe(undefined)
  expect(b('worker', { tool: 'Edit', file_path: ROOT + '/auditoria/docs_google/plan.md' })).toMatch(/no edita las copias/)
  expect(b('worker', { tool: 'Bash', command: 'echo x >> auditoria/docs_google/plan.md' })).toMatch(/no escribe en/)
  expect(b('worker', { tool: 'Bash', command: 'git commit -m x && go test ./...' })).toBe(undefined)
  expect(b('worker', { tool: 'mcp__claude_ai_Google_Docs__update_doc' })).toMatch(/no edita los Docs/)
  expect(b('worker', { tool: 'mcp__claude_ai_Google_Drive__create_file' })).toMatch(/no edita los Docs/)
  expect(b('worker', { tool: 'mcp__claude_ai_Google_Docs__read_doc' })).toBe(undefined)
  expect(b('worker', { tool: 'mcp__claude_ai_Google_Drive__read_file_content' })).toBe(undefined)
})

test('flujo: /orquestador fija el rol, manda el mensaje, bloquea y /sin-rol lo saca', async ($, on) => {
  const reloj = mock.clock(on, { now: 1_000 })
  mock.store(on)
  mock.env(on, { HOME: '/home/dani-h' })
  on('ui.status', () => ({ value: undefined }) as never)
  const escritos: Record<string, string> = {}
  const enviados: string[] = []
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('session.cwd', () => ({ value: ROOT }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: ROOT, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('fs.read', (_$, e) => {
    const path = String((e as unknown as { path: string }).path)
    if (path.endsWith('/.claude/equipo.md')) return { value: '---\nproyecto: Coresa Core\n---\nPlan: DOC123' } as never
    if (path.endsWith('/plantillas/orquestador.md')) return { value: 'ROL ORQUESTADOR' } as never
    throw new Error('ENOENT')
  })
  on('fs.write', (_$, e) => {
    const w = e as unknown as { path: string; text: string }
    escritos[w.path] = w.text
    return { value: undefined } as never
  })
  on('command.register', () => ({ value: undefined }) as never)
  const contextos: string[][] = []
  on('prompt.submit', (_$, e) => {
    enviados.push(e.text)
    contextos.push([...(e.context ?? [])])
    return { text: e.text, context: e.context }
  })
  let tokens = 50_000
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens, window: 200_000 }, rateLimits: [] } }) as never)
  on('tool.call', () => ({ result: 'ok' }))
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  const deny = async (input: unknown) => ((await $.tool.call(input as never)) as { deny?: string }).deny

  // la sesión normal no bloquea nada y no publica marca
  expect(await deny({ tool: 'Edit', file_path: ROOT + '/CLAUDE.md', old_string: 'a', new_string: 'b' })).toBe(undefined)
  expect((await $.command.run({ command: 'rol' } as never)).text).toMatch(/^Normal/)
  expect(Object.keys(escritos)).toEqual([])

  const r = await $.command.run({ command: 'orquestador', args: 'revisá el informe' } as never)
  expect(r.text).toMatch(/🎼 Orquestador activo en Coresa Core/)
  await reloj.advance(10)
  expect(enviados).toEqual(['revisá el informe'])
  expect(escritos['/home/dani-h/.claude/state/orquestador-worker/s1']).toBe('orquestador')
  expect(await deny({ tool: 'Edit', file_path: ROOT + '/CLAUDE.md', old_string: 'a', new_string: 'b' })).toMatch(/no edita el repo/)
  expect(await deny({ tool: 'Write', file_path: ROOT + '/auditoria/docs_google/plan.md', content: '' })).toBe(undefined)

  // las reglas del rol van en el context del comando, y no se repiten en los prompts siguientes
  expect((r.context ?? []).join('\n')).toMatch(/ROL ORQUESTADOR[\s\S]*DOC123/)
  expect(contextos[0]!.join('\n')).not.toMatch(/ROL ORQUESTADOR/)
  tokens = 80_000
  await $.prompt.submit({ text: 'seguí' })
  expect(contextos[1]!.join('\n')).not.toMatch(/ROL ORQUESTADOR/)

  // después de compactar (el contexto cae a menos de la mitad) se vuelven a pegar
  tokens = 20_000
  await $.prompt.submit({ text: 'tras compactar' })
  expect(contextos[2]!.join('\n')).toMatch(/ROL ORQUESTADOR/)

  // trabajando sin que llegue ningún mensaje: el contexto crece, se compacta, y vuelven con una herramienta
  const leer = async (mas: object = {}) => (((await $.tool.call({ tool: 'Read', file_path: '/x', ...mas } as never)) as { context?: string[] }).context ?? []).join('\n')
  tokens = 355_000
  expect(await leer()).toBe('')
  tokens = 120_000
  expect(await leer({ agentId: 'sub' })).toBe('')
  // un rechazo no las lleva y no las da por enviadas; dos en paralelo las mandan una sola vez
  expect(await deny({ tool: 'Edit', file_path: ROOT + '/CLAUDE.md', old_string: 'a', new_string: 'b' })).toMatch(/no edita el repo/)
  const dos = await Promise.all([leer(), leer()])
  expect(dos.filter(t => /ROL ORQUESTADOR/.test(t)).length).toBe(1)
  tokens = 200_000
  expect(await leer()).toBe('')

  expect((await $.command.run({ command: 'rol' } as never)).text).toMatch(/Orquestador en Coresa Core/)
  const sin = await $.command.run({ command: 'sin-rol' } as never)
  expect(sin.text).toMatch(/⚡ Sin rol/)
  expect((sin.context ?? []).join('\n')).toMatch(/sin-rol/)
  expect(escritos['/home/dani-h/.claude/state/orquestador-worker/s1']).toBe('sin-rol')
  expect(await deny({ tool: 'Edit', file_path: ROOT + '/CLAUDE.md', old_string: 'a', new_string: 'b' })).toBe(undefined)
  expect((await $.command.run({ command: 'rol' } as never)).text).toMatch(/Sin rol: sin protocolo/)
  // /worker pisa la marca
  await $.command.run({ command: 'worker', args: 'x' } as never)
  expect(escritos['/home/dani-h/.claude/state/orquestador-worker/s1']).toBe('worker')
})

test('un comando que choca no impide registrar los demás', async ($, on) => {
  mock.store(on)
  const registrados: string[] = []
  const avisos: string[] = []
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('ui.status', () => ({ value: undefined }) as never)
  on('ui.log', (_$, e) => {
    avisos.push(String((e as unknown as { text?: string; message?: string }).text ?? JSON.stringify(e)))
    return { value: undefined } as never
  })
  on('command.register', (_$, e) => {
    const name = (e as unknown as { name: string }).name
    if (name === 'orquestador') throw new Error('"/orquestador" refused: it is the user\'s /orquestador')
    registrados.push(name)
    return { value: undefined } as never
  })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  expect(registrados).toEqual(['worker', 'rol', 'sin-rol', 'canal', 'pausa', 'seguir'])
  expect(avisos.join('\n')).toMatch(/\/orquestador no se registró/)
})

test('seCompacto: el contexto cae a menos de la mitad del máximo', () => {
  expect(seCompacto(50_000, 60_000)).toBe(false)
  expect(seCompacto(50_000, 26_000)).toBe(false)
  expect(seCompacto(50_000, 24_000)).toBe(true)
  expect(seCompacto(50_000, undefined)).toBe(false)
  expect(seCompacto(50_000, 0)).toBe(false)
  expect(seCompacto(0, 1_000)).toBe(false)
})

test('si cambió la plantilla del rol, una sesión abierta recibe las reglas nuevas una vez; si no se puede leer, no cambia nada', async ($, on) => {
  const viejo = { rol: 'worker', root: ROOT, copias: 'docs', proyecto: 'p', prompt: 'REGLAS VIEJAS\n/.claude/equipo.md: no sabés', inyectado: true }
  mock.store(on, { 'rol:s1': viejo, 'rol:s2': viejo })
  mock.env(on, { HOME: '/h' })
  let id = 's1'
  let hay = false
  on('session.id', () => ({ value: id }))
  on('session.cwd', () => ({ value: ROOT }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 50_000, window: 400_000 }, rateLimits: [] } }) as never)
  on('fs.read', (_$, e) => {
    if (hay && String((e as unknown as { path: string }).path).endsWith('/plantillas/worker.md')) return { value: 'REGLAS NUEVAS' } as never
    throw new Error('ENOENT')
  })
  on('tool.call', () => ({ result: 'ok' }) as never)
  const leer = async () => (((await $.tool.call({ tool: 'Read', file_path: '/x' } as never)) as { context?: string[] }).context ?? []).join('\n')
  expect(await leer()).toBe('')
  id = 's2'
  hay = true
  expect(await leer()).toMatch(/REGLAS NUEVAS/)
  expect(await leer()).toBe('')
})

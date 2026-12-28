import { expect, mock, test } from 'claude-code/testing'
import { parseGit, parseShells } from '../hooks/register.tsx'

test('parseGit lee rama, ahead/behind y cambios', () => {
  const g = parseGit('## staging...origin/staging [ahead 2, behind 1]\n M app/x.py\n?? nuevo.txt\n')
  expect(g).toEqual({ branch: 'staging', dirty: 2, ahead: 2, behind: 1 })
  expect(parseGit('## main\n')).toEqual({ branch: 'main', dirty: 0, ahead: 0, behind: 0 })
  expect(parseGit('fatal: not a git repository')).toBe(null)
})

test('el HUD bajo el prompt muestra modelo, contexto, uso y agentes', async ($, on) => {
  mock.clock(on, { now: Date.parse('2098-12-31T22:00:00Z') })
  mock.store(on)
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.cwd', () => ({ value: '/home/dani-h/work/control_devo' }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '## main...origin/main [ahead 1]\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: 170000, window: 200000, percent: 85 },
      rateLimits: [{ kind: 'five_hour', percentUsed: 42, resetsAt: '2099-01-01T00:00:00Z' }],
      cost: { usd: 1.5 },
    },
  }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('agent.list', () => ({ value: [{ id: 'a1', description: 'Buscar el bug', type: 'Explore', status: 'running' }] }))
  on('ui.render', ($, e) => $.ui.resolve(e).Text({ children: ['? for shortcuts'] }))
  await $.session.start({ cwd: '/home/dani-h/work/control_devo', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'hud-devo', surface: 'terminal', component: 'PromptHint', props: { isDraft: false, isWorking: false, hint: '? for shortcuts' } as never })
  expect(await ui.find({ type: 'Text', text: /Opus 5\.5/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /85%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /reinicia en/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /producción/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /compact/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Buscar el bug/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\$/ })).toBeUndefined()
  await ui.unmount()
})

test('parseShells saca el comando de los shells de Claude', () => {
  const ps = " 12 /bin/bash -c source /h/.claude/shell-snapshots/s.sh || true && { 'eval' 'case x' ; } && eval 'npm run dev' < /dev/null && pwd -P >| /tmp/c\n 13 node mcp-server.js\n"
  expect(parseShells(ps)).toEqual([{ id: '12', type: 'shell', label: 'npm run dev' }])
})

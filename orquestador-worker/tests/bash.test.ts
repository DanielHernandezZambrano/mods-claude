import { expect, test } from 'claude-code/testing'
import { destinosBash, normalizarRuta } from '../hooks/bash.ts'
import { bloqueo } from '../hooks/register.ts'

const ROOT = '/repo/app'
const COPIAS = 'docs/copias'
const HOME = '/home/x'
const rutas = (c: string, cwd = ROOT) => destinosBash(c, cwd, HOME).map(d => d.ruta + (d.exacta ? '' : '?'))
const b = (rol: 'orquestador' | 'worker', command: string, cwd = ROOT) => bloqueo(rol, { tool: 'Bash', command }, ROOT, cwd, COPIAS, HOME)

test('normalizarRuta saca . y ..', () => {
  expect(normalizarRuta('/a/./b//../c/')).toBe('/a/c')
  expect(normalizarRuta('/../..')).toBe('/')
})

test('destinosBash sigue cd, variables, comillas y subshells', () => {
  for (const [c, esperado] of [
    ['cd /a && echo x > b.md', ['/a/b.md']],
    ['cd sub; sed -i s/a/b/ x.md y.md', [ROOT + '/sub/x.md', ROOT + '/sub/y.md']],
    ['(cd /a && touch b); touch c', ['/a/b', ROOT + '/c']],
    ['D=/tmp/s; mkdir -p $D/x && cp a "$D/con espacio"', ['/tmp/s/x', '/tmp/s/con espacio']],
    ['export D=/a; tee -a ${D}/b < c', ['/a/b']],
    ['A=/a; B=$A/b\nrm -f "$B"', ['/a/b']],
    ['F="a b"; rm $F', [ROOT + '/a', ROOT + '/b']],
    ["echo 'x > y' > 'z w'", [ROOT + '/z w']],
    ['cd ~/n && rm z; cd; rm w', [HOME + '/n/z', HOME + '/w']],
    ['echo x >"$HOME/a" 2>&1', [HOME + '/a']],
    ['cd x || exit 1\nmv a b', [ROOT + '/x/a', ROOT + '/x/b']],
    ['x=$(cd /a && echo 1 > b); touch c', ['/a/b', ROOT + '/c']],
    ['cp -t /a b c', ['/a']],
    ['mkdir -m 755 a; sed -i -e s/a/b/ -e s/c/d/ f; perl -pi -e "s/a/b/" g', [ROOT + '/a', ROOT + '/f', ROOT + '/g']],
    ['dd if=a of="b c"; truncate -s 0 d', [ROOT + '/b c', ROOT + '/d']],
    ['cmd &> a; cmd >| b; cmd >& c', [ROOT + '/a', ROOT + '/b', ROOT + '/c']],
    ["cat > a <<'E'\nrm b > c\nE\ntouch d", [ROOT + '/a', ROOT + '/d']],
    ['timeout 5 sudo rm a', [ROOT + '/a']],
  ] as [string, string[]][]) expect([c, rutas(c)]).toEqual([c, esperado])
})

test('destinosBash no confunde lecturas ni comparaciones con escrituras', () => {
  for (const c of [
    'sed -n 1,5p a', 'grep "a > b" c | head', '[[ $a > $b ]] && echo', '((i > 3))', 'echo $((a > 3))', 'cat <<< "a > b"', 'ls 2>/dev/null >&2 | cat',
    'ls # rm a > b', 'diff <(sort a) <(sort b)', 'git log --format="%h > %s"', "awk '$1 > 3' f",
  ]) expect([c, rutas(c).filter(r => !r.startsWith('/dev/'))]).toEqual([c, []])
})

test('lo que no se puede saber queda marcado, con la carpeta conocida', () => {
  expect(rutas('for f in a b; do rm /x/y/$f.md; done')).toEqual(['/x/y/?'])
  expect(rutas('rm $NADA/x')).toEqual(['/?'])
  expect(rutas('cd "$(otro)"; rm x')).toEqual(['/?'])
  expect(rutas('T=$(mktemp -d); touch $T/a')).toEqual(['/tmp/?'])
  expect(rutas('cd - && rm x')).toEqual(['/?'])
})

test('orquestador: pasa lo permitido aunque use cd o variables, y lo demás no', () => {
  for (const c of [
    'D=' + ROOT + '/docs/copias; cp /tmp/n.md $D/plan.md',
    'cd ' + HOME + '/.claude/projects/p/memory && sed -i s/a/b/ MEMORY.md',
    'S=/tmp/s/antes; mkdir -p $S && git archive HEAD docs | tar -x -C $S',
    'for f in a b; do cp /tmp/$f.png "/tmp/s/$f.png"; done',
    'for f in a b; do mv docs/copias/$f.md docs/copias/historial/; done',
    'mkdir -p docs/copias && cp /tmp/x docs/copias',
    'cd docs/copias && mv plan.md historial/',
  ]) expect([c, b('orquestador', c)]).toEqual([c, undefined])
  for (const c of [
    'D=' + ROOT + '/cmd; echo x > $D/main.go', 'cd cmd && sed -i s/a/b/ main.go', 'echo x > "cmd/main.go"', 'echo x > docs/copias/../../cmd/main.go',
    'S=/tmp/s; echo x > /tmp/../repo/app/a', 'cd /tmp && rm -rf ' + ROOT + '/cmd', 'rm -rf docs',
  ]) expect([c, b('orquestador', c)?.includes('solo escribe en')]).toEqual([c, true])
  expect(b('orquestador', 'echo x > $NADA/a')).toMatch(/no puedo saber dónde escribe \$NADA\/a.*ruta completa/)
  expect(bloqueo('orquestador', { tool: 'Write', file_path: ROOT + '/docs/copias/../../a.go' }, ROOT, ROOT, COPIAS)).toMatch(/no edita el repo/)
})

test('worker: no llega a las copias con cd, variables ni comillas, y lo demás sigue libre', () => {
  for (const c of [
    'cd docs/copias && sed -i s/a/b/ plan.md', 'D=docs/copias; echo x >> $D/plan.md', 'echo x > "docs/copias/plan.md"', "rm 'docs/copias/plan.md'",
    'cd docs && rm -rf copias', 'for f in docs/copias/*.md; do sed -i s/a/b/ $f; done', 'sed -i s/a/b/ docs/copias/plan.md otro.md',
  ]) expect([c, b('worker', c) !== undefined]).toEqual([c, true])
  expect(b('worker', 'sed -i s/a/b/ plan.md', ROOT + '/docs/copias')).toMatch(/no escribe en/)
  for (const c of [
    'S=/tmp/s; cat docs/copias/plan.md > $S/plan.md', 'for f in *.go; do sed -i s/a/b/ $f; done', 'echo x > $NADA/a', 'cp docs/copias/plan.md /tmp/x',
    'cd cmd && gofmt -w . > "$LOG"', 'mkdir -p docs/copias2 && touch docs/otro.md',
  ]) expect([c, b('worker', c)]).toEqual([c, undefined])
})

test('un repo que vive en /tmp se cuida igual; el resto de /tmp sigue libre', () => {
  const r = '/tmp/x/repo'
  const b = (rol: 'orquestador' | 'worker', command: string) => bloqueo(rol, { tool: 'Bash', command }, r, r, 'docs/copias', '/home/u')
  expect(b('orquestador', 'cd docs/copias && echo x > ../../a.py')).toContain('solo escribe en')
  expect(b('worker', 'cd docs/copias && echo x >> plan.md')).toContain('no escribe en')
  expect(b('orquestador', 'cd docs/copias && echo x > nota.md; echo y > /tmp/otra/z')).toBeUndefined()
  expect(b('worker', 'echo x > a.py; echo y > /tmp/otra/z')).toBeUndefined()
})

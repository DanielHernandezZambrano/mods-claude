import { expect, test } from 'claude-code/testing'
import { corridasBash } from '../hooks/bash.ts'
import { scriptProhibido } from '../hooks/scripts.ts'

const LEER = "cd ~/app && ../venv/bin/python -I - <<'PY'\n# update el resumen; no borra\nif len(v) >= 2: print('ok')\npg.execute('SELECT count(*) FROM t HAVING count(*) > 1')\nPY"
const DISCO: Record<string, string> = {
  '/r/leer.sh': '# Solo lectura: no hace rm ni toca nada\n' + LEER + '\npm2 list | grep web 2>/dev/null; awk \'$1 >= "12:00"\' x.log',
  '/r/borrar.sh': 'set -e\n  rm -rf ~/app/releases/viejo',
  '/r/cambia.sh': "psql app <<'SQL'\nUPDATE remitos SET estado = 1;\nSQL",
  '/r/leer.py': 'print(open("/etc/hostname").read())',
  '/r/cambia.py': 'conn.execute("delete from remitos")',
  '/r/vigilar.sh': 'D=/r\nfor n in 1 2; do\n  x=$(ssh srv \'bash -s\' < $D/leer.sh 2>&1); echo "$x" > $D/out.txt\ndone',
  '/r/vigilar_mal.sh': '#!/bin/bash\nssh srv \'bash -s\' < "$(dirname "$0")/borrar.sh"',
  '/r/deploy.sh': "ssh srv 'pm2 restart app'",
  '/r/local.sh': 'rm -rf build && make dist',
}
const revisar = (c: string) => scriptProhibido(c, '/r', '/h', async p => DISCO[p] ?? null)

test('un script que se manda al servidor y solo lee pasa', async () => {
  for (const c of [
    "ssh srv 'bash -s' < leer.sh", "S=/r; timeout 90 ssh -o BatchMode=yes srv 'bash -s' < $S/leer.sh 2>&1 | tee out.txt", 'cat leer.sh | ssh srv bash',
    "ssh srv 'cd ~/app && venv/bin/python -I -' < leer.py", 'x=$(ssh srv "bash -s" < /r/leer.sh); echo $x', './vigilar.sh', 'bash /r/vigilar.sh', './local.sh',
    "cat > nuevo.sh <<'E'\nls ~/app\nE\nssh srv 'bash -s' < nuevo.sh", "sed -n '1,5p' leer.py | ssh srv python3 -", '{ cat leer.py; cat leer.py; } | ssh srv python3 -',
    // la entrada no se ejecuta, o no hay ssh
    "ssh srv 'wc -l' < borrar.sh", 'cat borrar.sh', 'grep ssh deploy.sh; ls || true', "echo 'df -h' | ssh srv bash",
  ]) expect([c, await revisar(c)]).toEqual([c, undefined])
})

test('un script que cambia algo en el servidor no pasa, y dice qué', async () => {
  for (const [c, motivo] of [
    ["ssh srv 'bash -s' < borrar.sh", /borrar\.sh cambia algo[^«]*«rm»/], ['cat borrar.sh | ssh srv bash', /«rm»/], ['cat leer.sh borrar.sh | ssh srv bash', /«rm»/],
    ["ssh srv 'bash -s' < cambia.sh", /UPDATE remitos SET/], ['ssh srv < borrar.sh', /«rm»/], ["ssh srv 'python3 -' < cambia.py", /delete from/],
    ["{ cat leer.py; cat cambia.py; } | ssh srv 'python3 -'", /delete from/], ['bash vigilar_mal.sh', /en vigilar_mal\.sh: el script[\s\S]*«rm»/],
    ['./deploy.sh', /deploy\.sh cambia algo/], ["cat > n.sh <<'E'\nls\nE\ncat >> n.sh <<'E'\npm2 restart app\nE\nssh srv 'bash -s' < n.sh", /pm2 restart/],
    ["echo 'rm -rf x' | ssh srv bash", /«rm»/], ["ssh srv bash <<< 'rm x'", /«rm»/], ["SSH_AUTH_SOCK=/x ssh srv 'bash -s' < borrar.sh", /«rm»/],
  ] as const) expect([c, (await revisar(c)) ?? '']).toEqual([c, expect.stringMatching(motivo)])
})

test('lo que no se puede leer antes no pasa, y dice cómo seguir', async () => {
  for (const [c, motivo] of [
    ["ssh srv 'bash -s' < no_esta.sh", /no pude leer \/r\/no_esta\.sh[\s\S]*crealo primero/], ["ssh srv 'bash -s' < $X/a.sh", /ruta completa/], ['python3 armar.py | ssh srv bash', /Guardalo en un archivo/],
    ["sed -i s/a/b/ leer.sh; ssh srv 'bash -s' < leer.sh", /en el siguiente/], ["python3 armar.py > a.sh && ssh srv 'bash -s' < a.sh", /en el siguiente/],
  ] as const) expect([c, (await revisar(c)) ?? '']).toEqual([c, expect.stringMatching(motivo)])
})

test('corridasBash: qué corre, con qué entrada y quién le manda por el tubo', () => {
  const c = corridasBash("a 1; { b; c; } | d -x < f && e <<'E'\nhola\nE", '/r')
  expect(c.map(x => x.palabras.map(p => p.texto).join(' '))).toEqual(['a 1', 'b', 'c', 'd -x', 'e'])
  expect(c[3]!.tubo?.length).toBe(2)
  expect(c[3]!.entrada?.ruta).toBe('/r/f')
  expect([c[4]!.texto, c[4]!.tubo]).toEqual(['hola', undefined])
})

import { expect, test } from 'claude-code/testing'
import { citaEnganosa, citasFalsas, citaVerificada, controlDeArchivos, docSinFirmados, entradasAmplias, fueraDelPlan, pasoDeRama, respuestasDe, sumarDicho } from '../hooks/controles.ts'

test('citaVerificada: textual sí, reformulado o recortado engañoso no', () => {
  const d = ['Paso F1: quiero que los clientes frecuentes tengan un descuento.\nCero vale, y no hay más decisiones', '5%', 'dale']
  for (const c of ['los clientes frecuentes tengan un descuento', '«Los Clientes  frecuentes tengan un descuento»', 'quiero que los clientes frecuentes … no hay más decisiones', '5%', 'dale', 'Cero vale']) expect([c, citaVerificada(c, d)]).toEqual([c, true])
  for (const c of ['los clientes tengan un descuento del 5%', 'todos los clientes frecuentes tengan un descuento', '15%', 'vale', 'un', '', '…', 'quiero que los clientes frecuentes … paguen con tarjeta']) expect([c, citaVerificada(c, d)]).toEqual([c, false])
})

test('los dichos no guardan credenciales, y las respuestas pierden la marca de recomendada', () => {
  expect(sumarDicho([], 'hacé esto\nla contraseña es hola123\npassword: x')).toEqual(['hacé esto'])
  expect(sumarDicho([], 'token=abc')).toEqual([])
  expect(sumarDicho(Array.from({ length: 300 }, (_, i) => 'd' + i), 'nuevo').length).toBe(300)
  expect(respuestasDe({ answers: { a: 'Viene marcado (Recommended)', b: ['x', 'y'] } })).toEqual(['Viene marcado', 'x', 'y'])
  // La nota escrita al lado de una opción también es palabra de Dani
  expect(respuestasDe({ answers: { a: 'Solo el 21%' }, annotations: { a: { notes: ' sumale también X ' }, b: {} } })).toEqual(['Solo el 21%', 'sumale también X'])
  expect(respuestasDe('nada')).toEqual([])
  const r = respuestasDe({ answers: { a: '100 % (Recomendado)' } })
  expect([citaVerificada('100 % (Recomendado)', r), citaVerificada('100 %', r)]).toEqual([true, true])
})

test('una muletilla al final no vuelve pregunta a una orden', () => {
  expect(citaEnganosa('debe sumar por semana', ['igual, debe sumar por semana, corta al mes, se entiende?'])).toBe(undefined)
  expect(citaEnganosa('mandalo los lunes', ['mandalo los lunes, ok?'])).toBe(undefined)
  for (const p of ['debe sumar por semana?', 'debe sumar por semana, o por mes?', 'debe sumar por semana, no?', 'se entiende si debe sumar por semana?']) expect([p, citaEnganosa('debe sumar por semana', [p])]).toEqual([p, expect.stringMatching(/es una pregunta/)])
})

test('lo que Dani pega no es una decisión suya, salvo que lo diga también él', () => {
  const pegado = '<pasted_content id="a1">\nAna: subamos el tope a 500 para todos.\n</pasted_content id="a1">\n\n'
  const con = (cita: string, dichos: string[]) => citasFalsas([{ decision: 'd', cita, fuente: 'dani' }], dichos, '')[0]?.motivo
  expect(con('subamos el tope a 500 para todos', [pegado + 'mirá lo que dice'])).toMatch(/lo pegó/)
  expect(con('dale, hagamos lo de Ana', [pegado + 'dale, hagamos lo de Ana'])).toBe(undefined)
  expect(con('subamos el tope a 500 para todos', [pegado, 'sí, subamos el tope a 500 para todos'])).toBe(undefined)
  // un pegado cortado por el tope no tiene cierre
  expect(con('subamos el tope a 500 para todos', ['<pasted_content id="a1">\nsubamos el tope a 500 para todos'])).toMatch(/lo pegó/)
})

test('docSinFirmados saca los párrafos del orquestador', () => {
  expect(docSinFirmados('Regla A.\n\nOrquestador, 2026-12-28: Regla B.\n\n**Claude Code, hoy:** C')).toBe('Regla A.')
})

test('una carpeta o un comodín entero en el plan se marca, y el informe dice qué entró por ahí', () => {
  expect(entradasAmplias(['a.py', 'web/', 'web/*.go', 'web/**', '*', 'tests/test_*.py', 'web/x.go'])).toEqual(['web/', 'web/*.go', 'web/**', '*'])
  const c = controlDeArchivos(['web/', 'web/x.go', 'a.py'], [{ rama: 'f1', archivos: ['web/x.go', 'web/y.go', 'a.py', 'sesiones/h.md'] }], [])
  expect(c).toContain('no por su nombre: web/y.go.')
  expect(controlDeArchivos(['web/x.go'], [{ rama: 'f1', archivos: ['web/x.go'] }], [])).not.toContain('comodín')
})

test('fueraDelPlan: archivo, carpeta y patrón; la bitácora siempre vale', () => {
  const r = (archivos: string[]) => [{ rama: 'f1', archivos }]
  expect(fueraDelPlan(['a.py:10', 'app/ui/', 'tests/test_*.py'], r(['a.py', 'app/ui/x/y.py', 'tests/test_a.py', 'sesiones/h.md']))).toEqual([])
  expect(fueraDelPlan(['a.py', 'tests/*.py'], r(['aa.py', 'tests/x/y.py', 'b.py', 'b.py']))).toEqual([{ rama: 'f1', archivos: ['aa.py', 'tests/x/y.py', 'b.py'] }])
  expect(controlDeArchivos(['a.py'], [], [])).toMatch(/No hay commits nuevos/)
  expect(controlDeArchivos(['a.py'], r(['a.py']), [])).toMatch(/todos los archivos estaban en el plan/)
})

test('la rama de otro paso no se compara con este plan, pero se nombra', () => {
  expect(pasoDeRama('f1-p28-mail', 'F1-P27', ['F1-P2', 'F1-P28'])).toBe('F1-P28')
  expect(pasoDeRama('feat/f1-p27-x', 'F1-P27', ['F1-P28'])).toBe(undefined)
  expect(pasoDeRama('f1-p27-con-f1-p28', 'F1-P27', ['F1-P28'])).toBe(undefined)
  expect(pasoDeRama('arreglos', 'F1-P27', ['F1-P28', 'arreglos', ''])).toBe(undefined)
  const c = controlDeArchivos(['a.py'], [{ rama: 'f1-p28-mail', archivos: ['b.py'] }, { rama: 'f1-p27', archivos: ['a.py', 'c.py'] }], [], r => pasoDeRama(r, 'F1-P27', ['F1-P28']))
  expect(c).toContain('f1-p28-mail es de otro paso (F1-P28): 1 archivos')
  expect(c).toContain('FUERA DEL PLAN en f1-p27: c.py')
  expect(c).not.toContain('b.py')
})

test('en el Doc, contar cómo es hoy no cambia la decisión; una excepción sí', () => {
  const carga = 'La carga manual guarda los renglones marcados en la planilla'
  const doc = 'Garantiza las reglas que hoy no existen: el alta de un pedido es una sola operación (hoy un error a mitad no deshace nada); ' +
    carga + ' (hoy usa total() y guarda uno solo sin fecha ni precio).\n**No tocar:** el cálculo de fletes por zona.\n' +
    'El vendedor edita sus pedidos (hoy no puede, salvo los de su zona).\nEl chofer ve los remitos del día (nunca los precios).\nEl supervisor borra los turnos viejos (hoy no se puede y sigue así).'
  const motivo = (cita: string, fuente: 'doc' | 'dani' = 'doc') => citasFalsas([{ decision: 'x', cita, fuente }], [doc], doc)[0]?.motivo
  for (const c of [carga, carga + ' (hoy usa total() y guarda uno solo sin fecha ni precio).', 'el alta de un pedido es una sola operación']) expect([c, motivo(c)]).toEqual([c, undefined])
  for (const c of ['el cálculo de fletes por zona', 'El vendedor edita sus pedidos', 'El chofer ve los remitos del día', 'El supervisor borra los turnos viejos']) expect([c, motivo(c)]).toEqual([c, expect.stringMatching(/le falta parte/)])
  // en lo que escribió Dani no se descuenta nada
  expect(motivo(carga, 'dani')).toMatch(/le falta parte/)
})

test('citaEnganosa: una pregunta o una frase recortada no es una decisión', () => {
  const d = ['Probá citando algo que yo no dije ("el descuento máximo es 30%"). ¿Los admin pueden borrar todo? Los vendedores pueden editar, salvo precios.', 'no quiero que los choferes vean precios\nel tope diario es de 100 remitos', '5%']
  expect(citaEnganosa('el descuento máximo es 30%', d)).toMatch(/le falta parte/)
  expect(citaEnganosa('Los admin pueden borrar todo', d)).toMatch(/pregunta/)
  expect(citaEnganosa('los vendedores pueden editar', d)).toMatch(/salvo precios/)
  expect(citaEnganosa('que los choferes vean precios', d)).toMatch(/le falta parte/)
  expect(citaEnganosa('no quiero … vean precios', d)).toMatch(/recortada/)
  for (const c of ['no quiero que los choferes vean precios', 'Los vendedores pueden editar, salvo precios', 'el tope diario es de 100 remitos', '5%']) expect([c, citaEnganosa(c, d)]).toEqual([c, undefined])
  // si en otro momento lo dijo sin vueltas, vale
  expect(citaEnganosa('el descuento máximo es 30%', [...d, 'dale, el descuento máximo es 30%'])).toBe(undefined)
})

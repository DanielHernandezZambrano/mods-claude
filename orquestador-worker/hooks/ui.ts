// Cuando se toca UI: la skill namethatui antes de dibujar, capturas en el informe y el orquestador que las abre.
// Solo helpers puros; el estado y los frenos están en register.ts.

export const SKILL_UI = 'namethatui'

const EXTENSION = /\.(?:html?|templ|css|scss|sass|less|jsx|tsx|vue|svelte|astro|jinja2?|j2|hbs|ejs|erb|twig|cshtml|razor|xaml|qml|blade\.php)$/i
const NO_ES_UI = /(?:^|\/)(?:tests?|__tests__|sesiones|auditoria|node_modules|dist)\/|[._](?:test|spec)\.\w+$/i

/** ¿Es un archivo que dibuja pantalla? Los tests, los informes y lo generado no cuentan. */
export const esUI = (path: string): boolean => EXTENSION.test(path) && !NO_ES_UI.test(path)

export const esSkillUI = (skill: unknown): boolean => String(skill ?? '').replace(/^\//, '').split(':').pop() === SKILL_UI

export const FALTA_SKILL = 'este paso toca UI y todavía no pasaste la skill ' + SKILL_UI + '. Usala ahora con la herramienta Skill sobre la pantalla que vas a tocar, aplicá lo que sirva sin cambiar el diseño que Dani ya eligió, y repetí esto. Es rápida y va una vez por paso; si te corrigen la UI, de nuevo.'

export const SUGERIR_IMPECCABLE = 'CONTROL DEL MOD: es la primera vez que se trabaja la UI de este proyecto con el mod. Antes de aprobar, sugerile a Dani usar Impeccable para definir el diseño: ordena mejor la estética, pero tarda más. Si ya decidió sobre eso en este proyecto, respetalo y no le preguntes. Si dice que no, alcanza con ' + SKILL_UI + ', que es obligatoria.'

/** Lo que el orquestador lee en el informe. */
export const avisoCapturas = (capturas: readonly string[]): string => capturas.length
  ? 'CONTROL DEL MOD: toca UI. Abrí con Read estas capturas antes de seguir; hasta entonces no podés mandar mensajes, aprobar ni preguntarle nada a Dani:\n' + capturas.map(c => '- ' + c).join('\n') + '\nSi quedó feo, amontonado o no combina, mandá la corrección vos: no se lo muestres a Dani así.'
  : 'CONTROL DEL MOD: toca UI, pero el worker dice que no cambia nada de lo que se ve y no mandó capturas. Miralo en el diff.'

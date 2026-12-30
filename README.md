# mods de Claude Code

Cinco mods para [Claude Code](https://claude.com/claude-code) que uso a diario. Están en español rioplatense, igual que el flujo de trabajo que imponen.

| Mod | Qué hace |
|---|---|
| [`flujo-work`](flujo-work/) | Flujo por fases. Al arrancar la sesión, Claude entra en modo plan e investiga: bitácora `sesiones/`, memorias, notas de Obsidian y código. Sin plan aprobado no se edita, ni con Edit/Write ni por Bash. Cada fase cierra con un commit propio, sin `Co-Authored-By`, y con la herramienta `cerrar_fase`, que verifica que el commit exista y no haya cerrado otra fase (con `commit` se le dice cuál es, si ya hay más de uno). Nunca hace `git push` ni escribe en el remoto con `gh`: eso lo hace uno. Avisa cuándo conviene `/clear` o `/compact`. Cuando uno pide cerrar o dice que se va, le recuerda a Claude que guarde bitácora, memorias, Google Docs y Obsidian, y que deje las preguntas para la próxima sesión; esto vale en todas las sesiones, también con `/sin-rol`. Si la sesión es orquestador o corrió `/sin-rol` (mod `orquestador-worker`), no le aplica el protocolo ni el bloqueo sin plan. Si es worker, el plan lo aprueba el orquestador por el canal, sin modo plan. |
| [`aviso-fin`](aviso-fin/) | Sonido y notificación de escritorio (`paplay` + `notify-send`) cuando Claude termina, pregunta algo o se queda esperando un permiso de verdad. No avisa mientras hay subagentes trabajando. |
| [`orquestador-worker`](orquestador-worker/) | Dos sesiones sobre el mismo repo que se hablan solas. `/orquestador` revisa lo del worker, mantiene los Google Docs del plan y baja sus copias a `auditoria/docs_google/`; no toca código ni git. `/worker` hace todo lo del repo y nunca edita los Docs ni sus copias. Las reglas de cada rol viajan como contexto (después de compactar vuelven con el primer mensaje o con la primera herramienta que corra) y sus límites se aplican con bloqueos. El worker no edita hasta que el orquestador le aprueba el plan. Una corrección de un paso ya aprobado puede habilitar los archivos exactos que nombra, sin otro plan. La config de cada repo va en `.claude/equipo.md` (ver [`equipo.ejemplo.md`](orquestador-worker/equipo.ejemplo.md)). |
| [`hud-devo`](hud-devo/) | HUD sobre el prompt: modelo, rama y estado de git, contexto usado, límites de uso, costo y actividad de herramientas y subagentes, con alertas. |
| [`monitor-terminales`](monitor-terminales/) | Applet en el panel de Cinnamon con todas las terminales de Claude abiertas: cuántas están paradas esperándote (terminó, pregunta, plan para aprobar, pide permiso o se cortó) y un desplegable con cada una; click en una fila y te lleva a esa ventana. Subagentes y shells de fondo no cuentan como parada. La lista sale del registro propio de Claude (`~/.claude/sessions/`), así que aparecen todas las sesiones aunque no corran el mod; el mod suma si la espera es una pregunta o un plan y si el turno se cortó, y deja el applet instalado y en el panel al arrancar. |

## Instalación

Cloná el repo y apuntá Claude Code a las carpetas de los mods en `~/.claude/settings.json`:

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "/ruta/a/mods/hud-devo:/ruta/a/mods/flujo-work:/ruta/a/mods/aviso-fin:/ruta/a/mods/orquestador-worker:/ruta/a/mods/monitor-terminales"
  }
}
```

Los tipos de la API de mods (`.claude-plugin/types/`) los genera Claude Code y no se versionan.

## Paths a ajustar

Están fijos para mi máquina. Cambialos antes de usar los mods:

- `flujo-work/hooks/register.ts`: `VAULT`, la bóveda de Obsidian de donde salen las notas de proyecto y el diario.
- `aviso-fin/hooks/register.ts`: `SONIDOS`, la carpeta de `fin.ogg` y `pregunta.ogg`.

## monitor-terminales

Necesita Cinnamon (X11) y `wmctrl`. El click enfoca la ventana exacta en terminales que exportan `WINDOWID` (Alacritty, xterm, kitty); en la terminal integrada de Zed enfoca la ventana del proyecto (la pestaña de adentro no se puede elegir desde afuera). La primera sesión que arranca con el mod corre `monitor-terminales/applet/instalar.sh`: enlaza el applet `monitor-claude@dani` en `~/.local/share/cinnamon/applets/` y lo agrega a la izquierda del panel. El chip se oculta cuando no hay sesiones vivas.

## Comandos de flujo-work

- `/sin-protocolo`: apaga el flujo en la sesión. Los commits con `Co-Authored-By` siguen bloqueados.
- `/protocolo`: lo vuelve a encender.
- `/plan-ok`: da el plan por aprobado si saliste del modo plan a mano.

## Comandos de orquestador-worker

- `/orquestador <mensaje>`: la sesión pasa a ser el orquestador y le manda el mensaje.
- `/worker <mensaje>`: la sesión pasa a ser el worker y le manda el pedido.
- `/canal`: qué se dijeron las dos sesiones y qué se decidió (`/canal todo` muestra todo).
- `/pausa` y `/seguir <mensaje opcional>`: frenan y reanudan a las dos sesiones.
- `/rol`: muestra el rol activo (normal, orquestador, worker o sin rol).
- `/sin-rol`: sesión con poderes: sin rol, sin bloqueos y sin el protocolo de flujo-work. Push y `Co-Authored-By` siguen bloqueados.

El canal entre las dos sesiones son dos herramientas que usa Claude, no uno:

- `enviar`: el orquestador manda `pedido`, `siguiente` (un paso nuevo que queda en cola), `agregado`, `correccion` o `respuesta`; el worker manda `plan`, `informe`, `pregunta` o `avance` (un aviso que no espera respuesta). Encuentra sola a la otra sesión: rol opuesto, viva y en la misma carpeta (o la única en otro worktree del repo).
- Cuando un paso toca UI: el worker no puede editarla sin haber pasado antes la skill `namethatui` (si está instalada), el informe lleva capturas y el orquestador tiene que abrirlas antes de seguir. La primera vez en un proyecto, el mod le recuerda sugerir Impeccable.
- `aprobar_plan`: solo el orquestador. Habilita la edición del worker en `flujo-work`; no aprueba si quedan decisiones pendientes de la persona. Un plan o un pedido nuevo la vuelven a bloquear. Un `agregado` suma algo a un paso ya aprobado sin frenar lo que estaba habilitado: el worker manda un plan aparte solo de lo nuevo. En `archivos_extra` van los archivos que se autorizan al aprobar y el plan no declaraba.

Salvaguardas que aplica el mod, sin depender de que Claude obedezca:

- **Citas verificadas:** un pedido lleva las palabras textuales de la persona, y cada decisión de negocio de un plan aprobado lleva su cita. El mod las busca en lo que escribió o eligió en las terminales de ese repo (o en la copia del Doc, sin contar lo firmado por el orquestador). Rechaza la cita inventada, la pregunta y la frase a la que le recortaron un «no» o un «salvo». Para eso guarda en `~/.claude/plugins/store/` los últimos 300 mensajes por rol y repo, sin las líneas que parecen traer una credencial.
- **Archivos fuera del plan:** el plan declara qué archivos toca, y el mod antepone al informe lo que git muestra y no estaba declarado.
- **Tope de correcciones:** hasta 3 por punto, contadas por el mod. La cuarta se rechaza hasta que la persona escriba en la terminal del orquestador.
- **Aviso de traba:** si queda algo pendiente y el worker está quieto 5 minutos, espera un permiso o se cerró, avisa en la terminal del orquestador y con `notify-send`.
- **`/canal`:** los últimos movimientos, qué decidió la persona en cada plan aprobado y qué resolvió el orquestador sin preguntarle.
- **`/pausa` y `/seguir`:** frenan y reanudan a las dos sesiones desde cualquiera de ellas. En pausa solo pueden leer y contestar.

Las decisiones de negocio y funcionalidad, el push, el merge y los comandos que cambian algo en un servidor quedan para la persona. Staging la pueden leer los dos roles; producción, solo el worker y con el OK de la persona (es una regla, no un bloqueo). Los dos roles tienen bloqueados `ssh` que escribe, `scp`/`rsync` hacia afuera y `aws` que no sea consulta (por patrones: ayuda, pero no es una garantía). Después de un `/clear` hay que volver a correr el comando del rol.

Sin ningún comando la sesión es «normal»: sin rol, con el protocolo de flujo-work.

## Eventos que no llegan

Con una cuenta Team o Enterprise, Claude Code no les pasa a los mods del usuario `prompt.compose`, `classic.*` ni `session.compact`, y no se puede desactivar. Estos mods no los usan.

## Tests

```bash
claude plugin test flujo-work
claude plugin test aviso-fin
claude plugin test hud-devo
claude plugin test orquestador-worker
claude plugin test monitor-terminales
```

## Licencia

[MIT](LICENSE)

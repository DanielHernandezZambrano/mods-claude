# mods de Claude Code

Tres mods para [Claude Code](https://claude.com/claude-code) que uso a diario. Están en español rioplatense, igual que el flujo de trabajo que imponen.

| Mod | Qué hace |
|---|---|
| [`flujo-work`](flujo-work/) | Flujo por fases. Al arrancar la sesión, Claude entra en modo plan e investiga: bitácora `sesiones/`, memorias, notas de Obsidian y código. Sin plan aprobado no se edita, ni con Edit/Write ni por Bash. Cada fase cierra con un commit propio, sin `Co-Authored-By`, y con la herramienta `cerrar_fase`, que verifica que el commit exista. Nunca hace `git push` ni escribe en el remoto con `gh`: eso lo hace uno. Avisa cuándo conviene `/clear` o `/compact`. |
| [`aviso-fin`](aviso-fin/) | Sonido y notificación de escritorio (`paplay` + `notify-send`) cuando Claude termina, pregunta algo o se queda esperando un permiso de verdad. No avisa mientras hay subagentes trabajando. |
| [`hud-devo`](hud-devo/) | HUD sobre el prompt: modelo, rama y estado de git, contexto usado, límites de uso, costo y actividad de herramientas y subagentes, con alertas. |

## Instalación

Cloná el repo y apuntá Claude Code a las carpetas de los mods en `~/.claude/settings.json`:

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "/ruta/a/mods/hud-devo:/ruta/a/mods/flujo-work:/ruta/a/mods/aviso-fin"
  }
}
```

Los tipos de la API de mods (`.claude-plugin/types/`) los genera Claude Code y no se versionan.

## Paths a ajustar

Están fijos para mi máquina. Cambialos antes de usar los mods:

- `flujo-work/hooks/register.ts`: `VAULT`, la bóveda de Obsidian de donde salen las notas de proyecto y el diario.
- `aviso-fin/hooks/register.ts`: `SONIDOS`, la carpeta de `fin.ogg` y `pregunta.ogg`.

## Comandos de flujo-work

- `/sin-protocolo`: apaga el flujo en la sesión. Los commits con `Co-Authored-By` siguen bloqueados.
- `/protocolo`: lo vuelve a encender.
- `/plan-ok`: da el plan por aprobado si saliste del modo plan a mano.

## Tests

```bash
claude plugin test flujo-work
claude plugin test aviso-fin
claude plugin test hud-devo
```

## Licencia

[MIT](LICENSE)

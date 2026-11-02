---
proyecto: Nombre del Proyecto
copias: auditoria/docs_google
rama_base: main
---
# Nombre del Proyecto

Copiá este archivo a `<repo>/.claude/equipo.md` y completalo. El frontmatter lo lee el mod: `copias` es la única carpeta que el orquestador puede escribir y la que el worker no puede tocar. El resto del texto se suma tal cual al prompt de los dos roles.

## Docs de Google (mandan sobre cualquier copia)
- Plan: «Título del Doc», ID `…` → copia `auditoria/docs_google/plan.md`
- Carpeta del Drive: `…`

## Qué hace Dani
Pushea, mergea, deploya (cómo: …) y habla con … No le pidas nada que puedan hacer el orquestador o el worker.

## Criterios propios del proyecto
- Es grave: …
- Ramas: una por paso, con el ID en el nombre, desde `main`.

## Al empezar la sesión (orquestador)
Bajar el Doc del plan a la copia, leer el checklist, la última bitácora de `sesiones/` y el último informe del worker.

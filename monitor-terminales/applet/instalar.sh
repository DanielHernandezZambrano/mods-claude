#!/bin/sh
# Deja el applet monitor-claude@dani instalado y en el panel de Cinnamon, a la derecha del
# selector de escritorios. Idempotente: el mod lo corre en cada session.start.
set -eu
UUID=monitor-claude@dani
ORIGEN="$(cd "$(dirname "$0")" && pwd)/$UUID"
DESTINO="$HOME/.local/share/cinnamon/applets/$UUID"

mkdir -p "$HOME/.local/share/cinnamon/applets"
if [ "$(readlink "$DESTINO" 2>/dev/null)" != "$ORIGEN" ]; then
  rm -rf "$DESTINO"
  ln -s "$ORIGEN" "$DESTINO"
fi

command -v gsettings >/dev/null || exit 0
ACTUAL="$(gsettings get org.cinnamon enabled-applets)"
case "$ACTUAL" in *"$UUID"*) exit 0 ;; esac

# Agrega panel1:left:<después del último de la izquierda>:<uuid>:<id libre>
NUEVO="$(python3 -I - "$ACTUAL" "$UUID" <<'EOF'
import ast, sys
applets = ast.literal_eval(sys.argv[1].replace('@as ', ''))
uuid = sys.argv[2]
ids = [int(a.split(':')[4]) for a in applets if len(a.split(':')) > 4 and a.split(':')[4].isdigit()]
orden = [int(a.split(':')[2]) for a in applets if a.startswith('panel1:left:')]
applets.append('panel1:left:%d:%s:%d' % (max(orden, default=-1) + 1, uuid, max(ids, default=0) + 1))
print(str(applets))
EOF
)"
gsettings set org.cinnamon enabled-applets "$NUEVO"

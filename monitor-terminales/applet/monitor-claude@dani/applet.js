// Monitor de terminales Claude: chip en el panel con la cantidad de sesiones paradas y un desplegable
// con todas. Lee ~/.claude/state/monitor-terminales/<pid>.json, que escribe el mod monitor-terminales
// en cada sesión. Click en una fila → enfoca esa terminal (wmctrl).

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Clutter = imports.gi.Clutter;
const Util = imports.misc.util;
const ByteArray = imports.byteArray;

const DIR = GLib.get_home_dir() + '/.claude/state/monitor-terminales';
const CADA_MS = 1500;

const FONDO = '#1b1b1d';
const BORDE = 'rgba(230,230,230,0.75)';
const TEXTO = '#e6e6e6';
const TENUE = '#9a9a9f';

// clave → [texto, color, cuenta como parada]
const ESTADOS = {
  permiso: ['Pide permiso', '#e5534b', true],
  pregunta: ['Te pregunta', '#e0a340', true],
  plan: ['Plan para aprobar', '#b083f0', true],
  esperando: ['Esperando', '#e0a340', true],
  error: ['Se cortó (error)', '#e5534b', true],
  termino: ['Terminó', '#d97757', true],
  fondo: ['Shell de fondo', '#6cb6ff', false],
  trabajando: ['Trabajando', '#57ab5a', false],
  nueva: ['Sin empezar', TENUE, false],
};

function leerTexto(path) {
  try {
    const [ok, bytes] = GLib.file_get_contents(path);
    // /proc/<pid>/cmdline separa con NUL, y ByteArray.toString corta en el primero
    return ok ? ByteArray.toString(bytes.map(b => (b === 0 ? 32 : b))) : null;
  } catch (e) {
    return null;
  }
}

function vivo(pid) {
  const comm = leerTexto('/proc/' + pid + '/comm');
  return comm !== null && comm.trim() === 'claude';
}

// Un Bash de Claude que sigue vivo con la sesión idle es una shell de fondo
function tieneShellDeFondo(pid) {
  const hijos = (leerTexto('/proc/' + pid + '/task/' + pid + '/children') || '').trim().split(/\s+/).filter(Boolean);
  return hijos.some(h => (leerTexto('/proc/' + h + '/cmdline') || '').includes('shell-snapshots'));
}

function clasificar(s) {
  if (s.status === 'busy') return 'trabajando';
  if (s.status === 'waiting') {
    if (s.waitingFor === 'permission prompt' || s.waitingFor === 'sandbox request') return 'permiso';
    if (s.motivo === 'pregunta') return 'pregunta';
    if (s.motivo === 'plan') return 'plan';
    return 'esperando';
  }
  if (tieneShellDeFondo(s.pid)) return 'fondo';
  if (s.nueva) return 'nueva';
  return s.error ? 'error' : 'termino';
}

function hace(ms) {
  const seg = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (seg < 60) return 'recién';
  const min = Math.floor(seg / 60);
  if (min < 60) return 'hace ' + min + ' min';
  const h = Math.floor(min / 60);
  return 'hace ' + h + ' h ' + (min % 60) + ' min';
}

function limpiarTitulo(t) {
  // Claude antepone un spinner/estado al título ("✳ Claude Code", "◑ tarea")
  return (t || '').replace(/^[^\p{L}\p{N}]+/u, '').trim();
}

class MonitorClaude extends Applet.Applet {
  constructor(metadata, orientation, panelHeight, instanceId) {
    super(orientation, panelHeight, instanceId);
    this.set_applet_tooltip('Terminales de Claude');
    this.titulos = {};
    this.sesiones = [];
    this.firma = '';

    this.chip = new St.BoxLayout({
      style: 'background-color:' + FONDO + '; border:1px solid ' + BORDE + '; border-radius:6px; padding:1px 10px; spacing:8px;',
      y_align: Clutter.ActorAlign.CENTER,
    });
    this.nombre = new St.Label({ text: 'Claude', y_align: Clutter.ActorAlign.CENTER, style: 'color:' + TEXTO + '; font-weight:bold;' });
    this.badge = new St.Label({ text: '0', y_align: Clutter.ActorAlign.CENTER });
    this.resumen = new St.Label({ text: '', y_align: Clutter.ActorAlign.CENTER, style: 'color:' + TENUE + ';' });
    this.flecha = new St.Label({ text: '▾', y_align: Clutter.ActorAlign.CENTER, style: 'color:' + TENUE + ';' });
    this.chip.add_child(this.nombre);
    this.chip.add_child(this.badge);
    this.chip.add_child(this.resumen);
    this.chip.add_child(this.flecha);
    this.actor.add_actor(this.chip);
    this.actor.set_style('padding: 3px 6px;');

    this.menuManager = new PopupMenu.PopupMenuManager(this);
    this.menu = new Applet.AppletPopupMenu(this, orientation);
    this.menuManager.addMenu(this.menu);
    const estiloMenu = 'background-color:' + FONDO + '; border:1px solid ' + BORDE + '; border-radius:6px; color:' + TEXTO + ';';
    this.menu.box.set_style(estiloMenu + ' padding:4px 0;');

    this.actualizar();
    this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CADA_MS, () => {
      this.actualizar();
      return GLib.SOURCE_CONTINUE;
    });
  }

  leerSesiones() {
    const sesiones = [];
    let dir;
    try {
      dir = Gio.File.new_for_path(DIR).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    } catch (e) {
      return sesiones;
    }
    let info;
    while ((info = dir.next_file(null)) !== null) {
      const nombre = info.get_name();
      if (!nombre.endsWith('.json')) continue;
      const path = DIR + '/' + nombre;
      let s;
      try {
        s = JSON.parse(leerTexto(path) || '');
      } catch (e) {
        continue; // a medio escribir: se lee en la próxima vuelta
      }
      if (!s || !s.pid) continue;
      if (!vivo(s.pid)) {
        try { Gio.File.new_for_path(path).delete(null); } catch (e) {}
        continue;
      }
      s.clave = clasificar(s);
      sesiones.push(s);
    }
    dir.close(null);
    return sesiones;
  }

  // Títulos de las ventanas (Claude pone el de la sesión): wmctrl -l, asíncrono
  pedirTitulos() {
    Util.spawnCommandLineAsyncIO('', (stdout, stderr, code) => {
      if (code !== 0) return;
      const t = {};
      for (const linea of stdout.split('\n')) {
        const m = /^(0x[0-9a-f]+)\s+\S+\s+\S+\s+(.*)$/i.exec(linea);
        if (m) t[parseInt(m[1], 16)] = limpiarTitulo(m[2]);
      }
      this.titulos = t;
    }, { argv: ['wmctrl', '-l'] });
  }

  titulo(s) {
    const t = this.titulos[parseInt(s.windowId, 10)];
    return t && t !== 'Claude Code' ? t : s.lugar || 'Claude';
  }

  actualizar() {
    this.pedirTitulos();
    const sesiones = this.leerSesiones();
    sesiones.sort((a, b) => {
      const pa = ESTADOS[a.clave][2], pb = ESTADOS[b.clave][2];
      if (pa !== pb) return pa ? -1 : 1;
      return a.desde - b.desde;
    });
    this.sesiones = sesiones;
    const paradas = sesiones.filter(s => ESTADOS[s.clave][2]).length;

    this.actor.visible = sesiones.length > 0;
    this.badge.set_text(String(paradas));
    this.badge.set_style('color:#ffffff; font-weight:bold; border-radius:9px; padding:0 7px; background-color:' + (paradas > 0 ? '#d97757' : '#3a3a3e') + ';');
    this.resumen.set_text((paradas === 1 ? 'parada' : 'paradas') + ' · ' + sesiones.length + (sesiones.length === 1 ? ' terminal' : ' terminales'));

    const firma = JSON.stringify(sesiones.map(s => [s.pid, s.clave, this.titulo(s), s.lugar, hace(s.desde)]));
    if (firma !== this.firma) {
      this.firma = firma;
      this.armarMenu(paradas);
    }
  }

  armarMenu(paradas) {
    this.menu.removeAll();
    const cab = new PopupMenu.PopupBaseMenuItem({ reactive: false });
    cab.addActor(new St.Label({
      text: paradas + (paradas === 1 ? ' parada' : ' paradas') + ' de ' + this.sesiones.length,
      style: 'color:' + TENUE + '; font-size:0.9em;',
    }));
    this.menu.addMenuItem(cab);

    for (const s of this.sesiones) {
      const [texto, color, cuenta] = ESTADOS[s.clave];
      const item = new PopupMenu.PopupBaseMenuItem();
      const fila = new St.BoxLayout({ style: 'spacing:10px; min-width:340px;' });
      fila.add_child(new St.Label({ text: '●', y_align: Clutter.ActorAlign.CENTER, style: 'color:' + color + '; font-size:1.1em;' }));
      const col = new St.BoxLayout({ vertical: true });
      col.add_child(new St.Label({ text: this.titulo(s), style: 'color:' + TEXTO + ';' + (cuenta ? ' font-weight:bold;' : '') }));
      const carpeta = (s.cwd || '').split('/').filter(Boolean).pop() || s.cwd;
      col.add_child(new St.Label({
        text: carpeta + ' · ' + texto + ' · ' + hace(s.desde),
        style: 'color:' + (cuenta ? color : TENUE) + '; font-size:0.85em;',
      }));
      fila.add_child(col);
      item.addActor(fila);
      item.connect('activate', () => this.ir(s));
      this.menu.addMenuItem(item);
    }
  }

  ir(s) {
    const id = parseInt(s.windowId, 10);
    if (!id) return;
    Util.spawn(['wmctrl', '-i', '-a', '0x' + id.toString(16)]);
  }

  on_applet_clicked() {
    this.menu.toggle();
  }

  on_applet_removed_from_panel() {
    if (this.timer) GLib.source_remove(this.timer);
    this.timer = 0;
  }
}

function main(metadata, orientation, panelHeight, instanceId) {
  return new MonitorClaude(metadata, orientation, panelHeight, instanceId);
}

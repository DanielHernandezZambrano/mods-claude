// Monitor de terminales Claude: chip en el panel con la cantidad de sesiones paradas y un desplegable
// con todas. La lista sale del registro propio de Claude (~/.claude/sessions/<pid>.json: todas las
// sesiones interactivas, con o sin el mod, con status busy/waiting/idle y waitingFor). Si la sesión
// corre el mod monitor-terminales, ~/.claude/state/monitor-terminales/<pid>.json agrega si la espera
// es una pregunta o un plan, si se cortó por error y si todavía no empezó. El rol sale de la marca del
// mod orquestador-worker (~/.claude/state/orquestador-worker/<sessionId>).
// Click en una fila → enfoca esa terminal (wmctrl con el WINDOWID de la sesión).

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Main = imports.ui.main;
const St = imports.gi.St;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Clutter = imports.gi.Clutter;
const Util = imports.misc.util;
const ByteArray = imports.byteArray;

const HOME = GLib.get_home_dir();
const REGISTRO = HOME + '/.claude/sessions';
const EXTRAS = HOME + '/.claude/state/monitor-terminales';
const ROLES = HOME + '/.claude/state/orquestador-worker';
// Los cambios de estado llegan al instante por FileMonitor; el timer solo revisa /proc (procesos que
// murieron sin avisar, shells de fondo) y refresca el «hace X min»
const CADA_MS = 3000;
const REBOTE_MS = 150;

// clave → [texto, clase de color, cuenta como parada]
const ESTADOS = {
  permiso: ['Pide permiso', 'mc-rojo', true],
  error: ['Se cortó (error)', 'mc-rojo', true],
  pregunta: ['Te pregunta', 'mc-ambar', true],
  plan: ['Plan para aprobar', 'mc-ambar', true],
  esperando: ['Te espera', 'mc-ambar', true],
  termino: ['Terminó', 'mc-gris', true],
  fondo: ['Shell de fondo', 'mc-verde', false],
  trabajando: ['Trabajando', 'mc-verde', false],
};

// rol → [texto, clase]. Sin marca (o vacía, de versiones viejas de /sin-rol) la sesión es normal
const ROL = {
  normal: ['Normal', 'mc-rol-normal'],
  worker: ['🔧 Worker', 'mc-rol-worker'],
  orquestador: ['🎼 Orquestador', 'mc-rol-orq'],
  'sin-rol': ['⚡ Sin rol', 'mc-rol-sin'],
};

function rolDe(sessionId) {
  const marca = sessionId ? (leerTexto(ROLES + '/' + sessionId) || '').trim() : '';
  return marca !== 'normal' && Object.prototype.hasOwnProperty.call(ROL, marca) ? marca : 'normal';
}

function leerTexto(path) {
  try {
    const [ok, bytes] = GLib.file_get_contents(path);
    // /proc/<pid>/cmdline y environ separan con NUL, y ByteArray.toString corta en el primero
    return ok ? ByteArray.toString(bytes.map(b => (b === 0 ? 10 : b))) : null;
  } catch (e) {
    return null;
  }
}

function leerJson(path) {
  try {
    return JSON.parse(leerTexto(path) || '');
  } catch (e) {
    return null;
  }
}

function listar(dir) {
  const nombres = [];
  try {
    const en = Gio.File.new_for_path(dir).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = en.next_file(null)) !== null) nombres.push(info.get_name());
    en.close(null);
  } catch (e) {}
  return nombres;
}

// Vivo y el mismo proceso: el registro guarda procStart = campo 22 de /proc/<pid>/stat, así un pid
// reciclado no cuenta
function vivo(pid, procStart) {
  const stat = leerTexto('/proc/' + pid + '/stat');
  if (stat === null) return false;
  const campos = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return procStart ? campos[19] === String(procStart) : (leerTexto('/proc/' + pid + '/comm') || '').trim() === 'claude';
}

function windowIdDe(pid) {
  const m = /^WINDOWID=(\d+)$/m.exec(leerTexto('/proc/' + pid + '/environ') || '');
  return m ? m[1] : '';
}

// Un Bash de Claude que sigue vivo con la sesión idle es una shell de fondo
function tieneShellDeFondo(pid) {
  const hijos = (leerTexto('/proc/' + pid + '/task/' + pid + '/children') || '').trim().split(/\s+/).filter(Boolean);
  return hijos.some(h => (leerTexto('/proc/' + h + '/cmdline') || '').includes('shell-snapshots'));
}

function clasificar(s, extra) {
  if (s.status === 'busy') return 'trabajando';
  if (s.status === 'waiting') {
    if (s.waitingFor === 'permission prompt' || s.waitingFor === 'sandbox request') return 'permiso';
    if (extra && extra.status === 'waiting' && extra.motivo === 'pregunta') return 'pregunta';
    if (extra && extra.status === 'waiting' && extra.motivo === 'plan') return 'plan';
    return 'esperando';
  }
  if (tieneShellDeFondo(s.pid)) return 'fondo';
  return extra && extra.error ? 'error' : 'termino';
}

function padre(pid) {
  // /proc/<pid>/stat: "pid (comm) estado ppid ..."; comm puede tener espacios
  const stat = leerTexto('/proc/' + pid + '/stat') || '';
  const m = /\)\s+\S+\s+(\d+)/.exec(stat.slice(stat.lastIndexOf(')')));
  return m ? parseInt(m[1], 10) : 0;
}

function elegirVentana(s, ventanas) {
  const directa = parseInt(s.windowId, 10);
  if (directa && ventanas.some(v => v.id === directa)) return directa;
  // El primer ancestro con ventanas es la terminal (o el editor) donde corre claude
  let pid = padre(s.pid);
  for (let i = 0; pid > 1 && i < 8; i++, pid = padre(pid)) {
    const suyas = ventanas.filter(v => v.pid === pid);
    if (!suyas.length) continue;
    // La del proyecto: la carpeta más profunda del cwd que aparezca al inicio del título
    const partes = (s.cwd || '').split('/').filter(Boolean).reverse();
    for (const parte of partes) {
      const v = suyas.find(w => w.titulo === parte || w.titulo.startsWith(parte + ' '));
      if (v) return v.id;
    }
    return suyas[0].id;
  }
  return 0;
}

function hace(ms) {
  const seg = Math.max(0, Math.floor((Date.now() - (ms || Date.now())) / 1000));
  if (seg < 60) return 'recién';
  const min = Math.floor(seg / 60);
  if (min < 60) return 'hace ' + min + ' min';
  const h = Math.floor(min / 60);
  return 'hace ' + h + ' h ' + (min % 60) + ' min';
}

function carpeta(cwd) {
  return (cwd || '').split('/').filter(Boolean).pop() || cwd || '';
}

class MonitorClaude extends Applet.Applet {
  constructor(metadata, orientation, panelHeight, instanceId) {
    super(orientation, panelHeight, instanceId);
    // Sin tooltip: el chip ya dice qué es
    this._applet_tooltip.show = () => {};
    this.actor.add_style_class_name('mc-applet');
    // Inline gana sobre el tema en todos los estados (hover, menú abierto)
    this.actor.set_style('background-color: transparent; background-image: none; background-gradient-direction: none; box-shadow: none; border: none; padding: 2px 6px;');
    this.sesiones = [];
    this.firma = '';

    this.chip = new St.BoxLayout({ style_class: 'mc-chip', y_align: Clutter.ActorAlign.CENTER });
    this.badge = new St.Label({ style_class: 'mc-badge', text: '0', y_align: Clutter.ActorAlign.CENTER });
    this.resumen = new St.Label({ style_class: 'mc-tenue', text: '', x_expand: true, x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.CENTER });
    this.chip.add_child(new St.Label({ style_class: 'mc-nombre', text: 'Claude', y_align: Clutter.ActorAlign.CENTER }));
    this.chip.add_child(this.badge);
    this.chip.add_child(this.resumen);
    this.chip.add_child(new St.Label({ style_class: 'mc-tenue', text: '▾', y_align: Clutter.ActorAlign.CENTER }));
    this.actor.add_actor(this.chip);

    this.menuManager = new PopupMenu.PopupMenuManager(this);
    this.menu = new Applet.AppletPopupMenu(this, orientation);
    this.menuManager.addMenu(this.menu);
    this.menu.box.add_style_class_name('mc-menu');

    // El desplegable arranca en el borde izquierdo del chip (Cinnamon lo centra)
    const calcular = this.menu._calculatePosition.bind(this.menu);
    this.menu._calculatePosition = () => {
      const [, y] = calcular();
      const [x] = this.chip.get_transformed_position();
      const ancho = this.menu.actor.get_preferred_size()[2];
      const mon = Main.layoutManager.findMonitorForActor(this.actor);
      return [Math.round(Math.max(mon.x, Math.min(x, mon.x + mon.width - ancho))), y];
    };

    this.monitores = [];
    this.rebote = 0;
    for (const dir of [REGISTRO, EXTRAS, ROLES]) {
      try {
        GLib.mkdir_with_parents(dir, 0o700);
        const mon = Gio.File.new_for_path(dir).monitor_directory(Gio.FileMonitorFlags.NONE, null);
        mon.connect('changed', () => this.pedirActualizar());
        this.monitores.push(mon);
      } catch (e) {}
    }
    this.actualizar();
    this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CADA_MS, () => {
      this.actualizar();
      return GLib.SOURCE_CONTINUE;
    });
  }

  // Una ráfaga de escrituras se junta en una sola lectura
  pedirActualizar() {
    if (this.rebote) return;
    this.rebote = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REBOTE_MS, () => {
      this.rebote = 0;
      this.actualizar();
      return GLib.SOURCE_REMOVE;
    });
  }

  leerSesiones() {
    const sesiones = [];
    for (const nombre of listar(REGISTRO)) {
      if (!nombre.endsWith('.json')) continue;
      const s = leerJson(REGISTRO + '/' + nombre);
      if (!s || !s.pid || s.kind !== 'interactive' || !vivo(s.pid, s.procStart)) continue;
      const extra = leerJson(EXTRAS + '/' + s.pid + '.json');
      const clave = clasificar(s, extra);
      sesiones.push({
        pid: s.pid,
        nombre: s.name || (extra && extra.lugar) || carpeta(s.cwd),
        carpeta: carpeta(s.cwd),
        cwd: s.cwd,
        windowId: (extra && extra.windowId) || windowIdDe(s.pid),
        desde: s.statusUpdatedAt || s.updatedAt || s.startedAt,
        clave,
        rol: rolDe(s.sessionId),
      });
    }
    // Los archivos del mod de sesiones que ya no existen
    for (const nombre of listar(EXTRAS)) {
      const pid = parseInt(nombre, 10);
      if (pid && !vivo(pid)) {
        try { Gio.File.new_for_path(EXTRAS + '/' + nombre).delete(null); } catch (e) {}
      }
    }
    return sesiones;
  }

  actualizar() {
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
    if (paradas > 0) this.badge.add_style_class_name('mc-hay');
    else this.badge.remove_style_class_name('mc-hay');
    this.resumen.set_text((paradas === 1 ? 'parada' : 'paradas') + ' · ' + sesiones.length + (sesiones.length === 1 ? ' terminal' : ' terminales'));

    const firma = JSON.stringify(sesiones.map(s => [s.pid, s.clave, s.rol, s.nombre, hace(s.desde)]));
    if (firma !== this.firma) {
      this.firma = firma;
      this.armarMenu();
    }
  }

  armarMenu() {
    this.menu.removeAll();
    for (const s of this.sesiones) {
      const [texto, color] = ESTADOS[s.clave];
      const item = new PopupMenu.PopupBaseMenuItem();
      item.actor.add_style_class_name('mc-item');
      const fila = new St.BoxLayout({ style_class: 'mc-fila', x_expand: true });
      fila.add_child(new St.Label({ style_class: 'mc-punto ' + color, text: '●', y_align: Clutter.ActorAlign.CENTER }));
      const col = new St.BoxLayout({ vertical: true, x_expand: true });
      col.add_child(new St.Label({ style_class: 'mc-titulo', text: s.nombre }));
      col.add_child(new St.Label({ style_class: 'mc-sub', text: s.carpeta + ' · ' + hace(s.desde) }));
      fila.add_child(col);
      // Rol y estado en columnas de ancho fijo: los tags quedan alineados uno abajo del otro
      const [rolTexto, rolClase] = ROL[s.rol];
      const colRol = new St.BoxLayout({ style_class: 'mc-col-rol', y_align: Clutter.ActorAlign.CENTER });
      colRol.add_child(new St.Label({ style_class: 'mc-rol ' + rolClase, text: rolTexto, y_align: Clutter.ActorAlign.CENTER }));
      fila.add_child(colRol);
      const colEstado = new St.BoxLayout({ style_class: 'mc-col-estado', y_align: Clutter.ActorAlign.CENTER });
      colEstado.add_child(new St.Label({ style_class: 'mc-estado ' + color, text: texto, x_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER }));
      fila.add_child(colEstado);
      item.addActor(fila, { expand: true, span: -1 });
      item.connect('activate', () => this.ir(s));
      this.menu.addMenuItem(item);
    }
  }

  // Alacritty/xterm/kitty exportan el WINDOWID de X de su ventana. Zed (terminal integrada) pone uno
  // propio que no es de X: ahí se busca la ventana del proceso dueño de la terminal cuyo título
  // nombra la carpeta del proyecto (Zed titula «mi_proyecto — archivo»). La pestaña dentro de Zed
  // no se puede elegir desde afuera.
  ir(s) {
    Util.spawnCommandLineAsyncIO('', (stdout, stderr, code) => {
      if (code !== 0) return;
      const ventanas = [];
      for (const linea of stdout.split('\n')) {
        const m = /^(0x[0-9a-f]+)\s+(-?\d+)\s+(\d+)\s+\S+\s+(.*)$/i.exec(linea);
        if (m && m[2] !== '-1') ventanas.push({ id: parseInt(m[1], 16), pid: parseInt(m[3], 10), titulo: m[4] });
      }
      const destino = elegirVentana(s, ventanas);
      if (destino) Util.spawn(['wmctrl', '-i', '-a', '0x' + destino.toString(16)]);
    }, { argv: ['wmctrl', '-lp'] });
  }

  on_applet_clicked() {
    this.menu.toggle();
  }

  on_applet_removed_from_panel() {
    if (this.timer) GLib.source_remove(this.timer);
    if (this.rebote) GLib.source_remove(this.rebote);
    this.timer = this.rebote = 0;
    for (const mon of this.monitores) mon.cancel();
    this.monitores = [];
  }
}

function main(metadata, orientation, panelHeight, instanceId) {
  return new MonitorClaude(metadata, orientation, panelHeight, instanceId);
}

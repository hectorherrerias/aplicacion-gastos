// Convierte el Excel del banco (.xlsx, o el .xls que muchos bancos dan como HTML o XML) en texto CSV
// para el mismo importador de siempre. Todo ocurre en el navegador: el archivo no sale de tu dispositivo
// hasta que se manda el texto a tu GastosPro.

type Fila = string[];

const csv = (filas: Fila[]) =>
  filas.map((f) => f.map((c) => `"${String(c ?? '').replace(/"/g, '""').replace(/[\r\n]+/g, ' ').trim()}"`).join(';')).join('\n');

const esZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b;
const esOleViejo = (b: Uint8Array) => b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;

// --- ZIP mínimo (lo justo para leer un .xlsx) ---
async function leerZip(buf: ArrayBuffer): Promise<Map<string, () => Promise<string>>> {
  const v = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('El archivo Excel parece dañado.');
  const total = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const dec = new TextDecoder('utf-8');
  const out = new Map<string, () => Promise<string>>();
  for (let k = 0; k < total; k++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const metodo = v.getUint16(p + 10, true);
    const comp = v.getUint32(p + 20, true);
    const nLen = v.getUint16(p + 28, true);
    const eLen = v.getUint16(p + 30, true);
    const cLen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const nombre = dec.decode(u8.subarray(p + 46, p + 46 + nLen));
    p += 46 + nLen + eLen + cLen;
    out.set(nombre, async () => {
      const ini = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      const datos = u8.slice(ini, ini + comp);
      if (metodo === 0) return dec.decode(datos);
      if (metodo !== 8) throw new Error('Formato de Excel no compatible.');
      const s = new Blob([datos]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return dec.decode(await new Response(s).arrayBuffer());
    });
  }
  return out;
}

const xml = (t: string) => new DOMParser().parseFromString(t, 'application/xml');
const hijos = (el: Element | Document, nombre: string) => Array.from(el.getElementsByTagNameNS('*', nombre));

// Formatos de número que son fechas (los de serie de Excel y los propios con d/m/y)
const FECHAS_FIJAS = new Set([14, 15, 16, 17, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
const esFormatoFecha = (codigo: string) => /[dmy]/i.test(codigo.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')) && !/0\.0|#/.test(codigo);

function serieAFecha(n: number): string {
  const d = new Date(Math.round((n - 25569) * 86400000));
  return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
}

const colDe = (ref: string) => {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

async function xlsxAFilas(buf: ArrayBuffer): Promise<Fila[]> {
  const zip = await leerZip(buf);
  const leer = async (n: string) => (zip.has(n) ? zip.get(n)!() : '');
  // Primera hoja del libro
  let hoja = 'xl/worksheets/sheet1.xml';
  const wb = await leer('xl/workbook.xml');
  const rels = await leer('xl/_rels/workbook.xml.rels');
  if (wb && rels) {
    const primera = hijos(xml(wb), 'sheet')[0];
    const rid = primera?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || primera?.getAttribute('r:id');
    const rel = hijos(xml(rels), 'Relationship').find((r) => r.getAttribute('Id') === rid);
    const destino = rel?.getAttribute('Target');
    if (destino) hoja = destino.startsWith('/') ? destino.slice(1) : `xl/${destino.replace(/^\.\//, '')}`;
  }
  if (!zip.has(hoja)) hoja = [...zip.keys()].find((k) => /^xl\/worksheets\/[^/]+\.xml$/.test(k)) || hoja;
  if (!zip.has(hoja)) throw new Error('No encuentro ninguna hoja en el Excel.');

  const textos = hijos(xml(await leer('xl/sharedStrings.xml') || '<sst/>'), 'si').map((si) => hijos(si, 't').map((t) => t.textContent || '').join(''));
  const estilos = xml(await leer('xl/styles.xml') || '<styleSheet/>');
  const propios = new Map(hijos(estilos, 'numFmt').map((f) => [Number(f.getAttribute('numFmtId')), f.getAttribute('formatCode') || '']));
  const xfs = hijos(estilos, 'cellXfs')[0];
  const esFecha = (xfs ? hijos(xfs, 'xf') : []).map((x) => {
    const id = Number(x.getAttribute('numFmtId') || 0);
    return FECHAS_FIJAS.has(id) || (propios.has(id) && esFormatoFecha(propios.get(id)!));
  });

  const filas: Fila[] = [];
  for (const row of hijos(xml(await leer(hoja)), 'row')) {
    const fila: Fila = [];
    hijos(row, 'c').forEach((c, i) => {
      const ref = c.getAttribute('r');
      const col = ref ? colDe(ref) : i;
      const t = c.getAttribute('t');
      const v = hijos(c, 'v')[0]?.textContent ?? '';
      let valor = '';
      if (t === 's') valor = textos[Number(v)] ?? '';
      else if (t === 'inlineStr') valor = hijos(c, 't').map((x) => x.textContent || '').join('');
      else if (t === 'str' || t === 'e') valor = v;
      else if (t === 'b') valor = v === '1' ? 'VERDADERO' : 'FALSO';
      else if (v !== '') {
        const n = Number(v);
        valor = esFecha[Number(c.getAttribute('s') || 0)] && n > 0 && n < 2958466 ? serieAFecha(n) : String(Math.round(n * 1e6) / 1e6);
      }
      fila[col] = valor;
    });
    filas.push(Array.from(fila, (x) => x ?? ''));
  }
  return filas;
}

// --- Excel antiguo (.xls binario, BIFF8 dentro de un contenedor OLE) ---
function oleStream(buf: ArrayBuffer, nombres: string[]): Uint8Array {
  const v = new DataView(buf);
  const u8 = new Uint8Array(buf);
  const ss = 1 << v.getUint16(30, true);
  const mss = 1 << v.getUint16(32, true);
  const off = (sec: number) => 512 + sec * ss;
  const FIN = 0xfffffffe;
  // FAT a partir del DIFAT
  const fatSecs: number[] = [];
  for (let i = 0; i < 109; i++) { const s = v.getUint32(76 + i * 4, true); if (s < FIN) fatSecs.push(s); }
  let dif = v.getUint32(68, true);
  for (let n = v.getUint32(72, true); n > 0 && dif < FIN; n--) {
    for (let i = 0; i < ss / 4 - 1; i++) { const s = v.getUint32(off(dif) + i * 4, true); if (s < FIN) fatSecs.push(s); }
    dif = v.getUint32(off(dif) + ss - 4, true);
  }
  const fat: number[] = [];
  for (const s of fatSecs) for (let i = 0; i < ss / 4; i++) fat.push(v.getUint32(off(s) + i * 4, true));
  const cadena = (ini: number, tabla: number[]) => { const out: number[] = []; for (let s = ini; s < FIN && out.length <= tabla.length; s = tabla[s]) out.push(s); return out; };
  const leerCadena = (ini: number, tam?: number) => {
    const secs = cadena(ini, fat);
    const out = new Uint8Array(secs.length * ss);
    secs.forEach((s, i) => out.set(u8.subarray(off(s), off(s) + ss), i * ss));
    return tam === undefined ? out : out.subarray(0, tam);
  };
  const dir = leerCadena(v.getUint32(48, true));
  const dv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  const entradas: { nombre: string; tipo: number; ini: number; tam: number }[] = [];
  for (let p = 0; p + 128 <= dir.length; p += 128) {
    const nl = dv.getUint16(p + 64, true);
    let nombre = '';
    for (let i = 0; i + 2 < nl; i += 2) nombre += String.fromCharCode(dv.getUint16(p + i, true));
    entradas.push({ nombre, tipo: dir[p + 66], ini: dv.getUint32(p + 116, true), tam: dv.getUint32(p + 120, true) });
  }
  const e = entradas.find((x) => x.tipo === 2 && nombres.includes(x.nombre));
  if (!e) throw new Error('No encuentro los datos dentro del Excel.');
  if (e.tam >= v.getUint32(56, true)) return leerCadena(e.ini, e.tam);
  // Flujo pequeño: va en el mini-stream de la entrada raíz
  const raiz = leerCadena(entradas[0].ini);
  const mfat: number[] = [];
  const mf = leerCadena(v.getUint32(60, true));
  const mfv = new DataView(mf.buffer, mf.byteOffset, mf.byteLength);
  for (let i = 0; i + 4 <= mf.length; i += 4) mfat.push(mfv.getUint32(i, true));
  const secs = cadena(e.ini, mfat);
  const out = new Uint8Array(secs.length * mss);
  secs.forEach((s, i) => out.set(raiz.subarray(s * mss, s * mss + mss), i * mss));
  return out.subarray(0, e.tam);
}

class Trozos {
  i = 0; p = 0;
  t: Uint8Array[];
  constructor(t: Uint8Array[]) { this.t = t; }
  private ver() { while (this.i < this.t.length && this.p >= this.t[this.i].length) { this.i++; this.p = 0; } }
  fin() { this.ver(); return this.i >= this.t.length; }
  u8() { this.ver(); return this.t[this.i]?.[this.p++] ?? 0; }
  u16() { return this.u8() | (this.u8() << 8); }
  u32() { return (this.u16() | (this.u16() << 16)) >>> 0; }
  saltar(n: number) { for (let k = 0; k < n; k++) this.u8(); }
  // Cadena Unicode de BIFF8; si cruza un CONTINUE, el trozo nuevo empieza con su propio byte de opciones
  cadena(conLong16 = true) {
    const n = conLong16 ? this.u16() : this.u8();
    let op = this.u8();
    const rico = op & 8 ? this.u16() : 0;
    const ext = op & 4 ? this.u32() : 0;
    let s = '';
    for (let k = 0; k < n; k++) {
      if (k > 0 && this.p >= (this.t[this.i]?.length ?? 0) && this.i + 1 < this.t.length) { this.i++; this.p = 0; op = this.u8(); }
      s += String.fromCharCode(op & 1 ? this.u16() : this.u8());
    }
    this.saltar(rico * 4 + ext);
    return s;
  }
}

function xlsAFilas(buf: ArrayBuffer): Fila[] {
  const wb = oleStream(buf, ['Workbook', 'Book']);
  const dv = new DataView(wb.buffer, wb.byteOffset, wb.byteLength);
  const recs: { tipo: number; datos: Uint8Array }[] = [];
  for (let p = 0; p + 4 <= wb.length;) {
    const tipo = dv.getUint16(p, true);
    const len = dv.getUint16(p + 2, true);
    recs.push({ tipo, datos: wb.subarray(p + 4, p + 4 + len) });
    p += 4 + len;
  }
  const sst: string[] = [];
  const formatos = new Map<number, string>();
  const xfFmt: number[] = [];
  let base1904 = false;
  let hoja = -1; // índice del BOF de la primera hoja de cálculo
  let bofs = 0;
  for (let k = 0; k < recs.length; k++) {
    const { tipo, datos } = recs[k];
    const d = new DataView(datos.buffer, datos.byteOffset, datos.byteLength);
    if (tipo === 0x0809) {
      if (bofs === 0 && d.getUint16(0, true) !== 0x0600) throw new Error('Es un Excel demasiado antiguo. Guárdalo como .xlsx o CSV y súbelo otra vez.');
      if (bofs > 0 && d.getUint16(2, true) === 0x0010 && hoja < 0) hoja = k;
      bofs++;
    } else if (hoja < 0) {
      if (tipo === 0x002f) throw new Error('El Excel tiene contraseña. Ábrelo, quítasela o guárdalo como CSV, y súbelo otra vez.');
      if (tipo === 0x0022) base1904 = d.getUint16(0, true) === 1;
      else if (tipo === 0x00e0) xfFmt.push(d.getUint16(2, true));
      else if (tipo === 0x041e) { const r = new Trozos([datos]); const id = r.u16(); formatos.set(id, r.cadena()); }
      else if (tipo === 0x00fc) {
        const t = [datos];
        while (recs[k + 1]?.tipo === 0x003c) t.push(recs[++k].datos);
        const r = new Trozos(t);
        r.u32();
        const n = r.u32();
        for (let j = 0; j < n && !r.fin(); j++) sst.push(r.cadena());
      }
    }
  }
  if (hoja < 0) throw new Error('No encuentro ninguna hoja en el Excel.');
  const esFecha = xfFmt.map((id) => FECHAS_FIJAS.has(id) || (formatos.has(id) && esFormatoFecha(formatos.get(id)!)));
  const valorNum = (xf: number, n: number) => (esFecha[xf] && n > 0 && n < 2958466 ? serieAFecha(n + (base1904 ? 1462 : 0)) : String(Math.round(n * 1e6) / 1e6));
  const rk = (x: number) => {
    let n: number;
    if (x & 2) n = x >> 2;
    else { const b = new DataView(new ArrayBuffer(8)); b.setUint32(4, x & 0xfffffffc, true); n = b.getFloat64(0, true); }
    return x & 1 ? n / 100 : n;
  };
  const filas: Fila[] = [];
  const poner = (r: number, c: number, val: string) => { (filas[r] ||= [])[c] = val; };
  let pendiente: [number, number] | null = null;
  for (let k = hoja + 1; k < recs.length; k++) {
    const { tipo, datos } = recs[k];
    if (tipo === 0x000a) break;
    const d = new DataView(datos.buffer, datos.byteOffset, datos.byteLength);
    const r = datos.length >= 4 ? d.getUint16(0, true) : 0;
    const c = datos.length >= 4 ? d.getUint16(2, true) : 0;
    if (tipo === 0x00fd) poner(r, c, sst[d.getUint32(6, true)] ?? '');
    else if (tipo === 0x0203) poner(r, c, valorNum(d.getUint16(4, true), d.getFloat64(6, true)));
    else if (tipo === 0x027e) poner(r, c, valorNum(d.getUint16(4, true), rk(d.getUint32(6, true))));
    else if (tipo === 0x00bd) {
      const ult = d.getUint16(datos.length - 2, true);
      for (let col = c, p = 4; col <= ult; col++, p += 6) poner(r, col, valorNum(d.getUint16(p, true), rk(d.getUint32(p + 2, true))));
    } else if (tipo === 0x0204) { const t = new Trozos([datos.subarray(6)]); poner(r, c, t.cadena()); }
    else if (tipo === 0x0006) {
      if (d.getUint16(12, true) === 0xffff) {
        const t = datos[6];
        if (t === 0) pendiente = [r, c];
        else if (t === 1) poner(r, c, datos[8] ? 'VERDADERO' : 'FALSO');
      } else poner(r, c, valorNum(d.getUint16(4, true), d.getFloat64(6, true)));
    } else if (tipo === 0x0207 && pendiente) { poner(pendiente[0], pendiente[1], new Trozos([datos]).cadena()); pendiente = null; }
  }
  return Array.from(filas, (f) => Array.from(f || [], (x) => x ?? ''));
}

// .xls que en realidad es una tabla HTML (muy habitual en bancos) o XML de Excel 2003
function marcadoAFilas(texto: string): Fila[] {
  if (/<\?xml/i.test(texto.slice(0, 200)) && /<Workbook/i.test(texto)) {
    const d = xml(texto);
    return hijos(d, 'Row').map((r) => {
      const fila: Fila = [];
      let col = 0;
      for (const c of hijos(r, 'Cell')) {
        const idx = c.getAttributeNS('urn:schemas-microsoft-com:office:spreadsheet', 'Index') || c.getAttribute('ss:Index');
        if (idx) col = Number(idx) - 1;
        const dato = hijos(c, 'Data')[0];
        let val = dato?.textContent || '';
        if ((dato?.getAttributeNS('urn:schemas-microsoft-com:office:spreadsheet', 'Type') || dato?.getAttribute('ss:Type')) === 'DateTime') {
          const m = val.match(/^(\d{4})-(\d{2})-(\d{2})/);
          if (m) val = `${m[3]}/${m[2]}/${m[1]}`;
        }
        fila[col++] = val;
      }
      return Array.from(fila, (x) => x ?? '');
    });
  }
  const d = new DOMParser().parseFromString(texto, 'text/html');
  return Array.from(d.querySelectorAll('tr')).map((tr) => Array.from(tr.querySelectorAll('th,td')).map((td) => (td.textContent || '').replace(/\s+/g, ' ').trim()));
}

function decodificar(buf: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

/** Lee CSV, TXT, XLSX, XLS (antiguo o el HTML de los bancos) y devuelve texto CSV listo para importar. */
export async function archivoATextoCsv(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const ini = new Uint8Array(buf.slice(0, 8));
  if (esZip(ini)) {
    if (typeof DecompressionStream === 'undefined') throw new Error('Este navegador no puede leer Excel. Actualízalo o guarda el archivo como CSV.');
    return csv(await xlsxAFilas(buf));
  }
  if (esOleViejo(ini)) {
    try {
      return csv(xlsAFilas(buf));
    } catch (e: any) {
      throw new Error(e?.message?.startsWith('Es un') || e?.message?.startsWith('El Excel') ? e.message : 'No he podido leer este Excel. Ábrelo en Excel o Numbers, guárdalo como .xlsx o CSV y súbelo otra vez.');
    }
  }
  const texto = decodificar(buf);
  if (/^\s*</.test(texto.slice(0, 500))) return csv(marcadoAFilas(texto));
  return texto;
}

import { Router, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db';
import { authMiddleware, AuthenticatedRequest } from '../auth';
import { runSafetyBackup } from '../backup';
import { CATEGORIAS, deducirCategoria, plano, palabras, aprenderCategoria } from '../categorias';

// Punto central de finanzas: cuentas, ingresos, panel de resumen, importar extractos del banco (CSV)
// y preguntas a la IA local (Ollama, dentro del mini PC: los datos no salen de casa).
export const finanzasRouter = Router();
finanzasRouter.use(authMiddleware);

const INGRESO_CATS = ['nomina', 'extra', 'bizum', 'intereses', 'otros'];
const TIPOS_CUENTA = ['banco', 'ahorro', 'tarjeta', 'efectivo', 'inversion', 'otra'];
const MAX_DESC = 500;

const r2 = (n: number) => Math.round(n * 100) / 100;
const hoy = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
const nuevoId = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
const fechaOk = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const uid = (req: AuthenticatedRequest, res: Response): string | null => {
  const u = req.user?.userId;
  if (!u) res.status(401).json({ error: 'No autorizado' });
  return u || null;
};
const cuentaDe = (userId: string, id: unknown): string | null => {
  if (!id || typeof id !== 'string') return null;
  const r = db.prepare('SELECT id FROM accounts WHERE id = ? AND user_id = ?').get(id, userId) as { id: string } | undefined;
  return r ? r.id : null;
};

// ---------------------------------------------------------------- Cuentas
interface CuentaRow { id: string; name: string; kind: string; bank: string; color: string; balance_ref: number | null; balance_date: string | null; archived: number; created_at: number }

// Saldo = saldo que diste en una fecha + todo lo que ha entrado y salido de esa cuenta después
function saldo(userId: string, c: CuentaRow): number | null {
  if (c.balance_ref === null || c.balance_ref === undefined) return null;
  const desde = c.balance_date || '0000-00-00';
  const e = db.prepare(`SELECT COALESCE(SUM(CASE WHEN type = 'refund' THEN amount ELSE -amount END), 0) AS t
                          FROM expenses WHERE user_id = ? AND account_id = ? AND date > ?`).get(userId, c.id, desde) as { t: number };
  const i = db.prepare('SELECT COALESCE(SUM(amount), 0) AS t FROM incomes WHERE user_id = ? AND account_id = ? AND date > ?')
    .get(userId, c.id, desde) as { t: number };
  const t = db.prepare(`SELECT COALESCE(SUM(CASE WHEN sentido = 'entra' THEN amount ELSE -amount END), 0) AS t
                          FROM traspasos WHERE user_id = ? AND account_id = ? AND date > ?`).get(userId, c.id, desde) as { t: number };
  return r2(c.balance_ref + e.t + i.t + t.t);
}
const cuentaJson = (userId: string, c: CuentaRow) => ({
  id: c.id, name: c.name, kind: c.kind, bank: c.bank || '', color: c.color || '#059669',
  balanceRef: c.balance_ref, balanceDate: c.balance_date, archived: !!c.archived, balance: saldo(userId, c),
  movimientos: (db.prepare('SELECT (SELECT COUNT(*) FROM expenses WHERE user_id = ? AND account_id = ?) + (SELECT COUNT(*) FROM incomes WHERE user_id = ? AND account_id = ?) AS n')
    .get(userId, c.id, userId, c.id) as { n: number }).n,
  ...ultimaSubida(userId, c.id),
});
// Cuándo subiste el último Excel de esta cuenta y hasta qué fecha llegaban sus movimientos
function ultimaSubida(userId: string, accountId: string): { subidoEl: number | null; hasta: string | null } {
  const r = db.prepare(`SELECT MAX(created_at) AS subido, MAX(date) AS hasta FROM (
      SELECT created_at, date FROM expenses WHERE user_id = ? AND account_id = ? AND import_hash IS NOT NULL
      UNION ALL SELECT created_at, date FROM incomes WHERE user_id = ? AND account_id = ? AND import_hash IS NOT NULL
      UNION ALL SELECT created_at, date FROM traspasos WHERE user_id = ? AND account_id = ? AND import_hash IS NOT NULL)`)
    .get(userId, accountId, userId, accountId, userId, accountId) as { subido: number | null; hasta: string | null };
  return { subidoEl: r.subido ?? null, hasta: r.hasta ?? null };
}

// Categoría que propone la app para una descripción (formulario de gasto) y aprender cuando la cambias
finanzasRouter.get('/categoria', (req: AuthenticatedRequest, res: Response) => {
  const userId = uid(req, res); if (!userId) return;
  const d = String(req.query.d || '').trim().slice(0, 200);
  res.json(d ? deducirCategoria(userId, d) : { categoria: 'otros', como: '' });
});
finanzasRouter.post('/categoria/aprender', (req: AuthenticatedRequest, res: Response) => {
  const userId = uid(req, res); if (!userId) return;
  const d = String(req.body?.descripcion || '').trim().slice(0, 200);
  const c = String(req.body?.categoria || '');
  if (d && CATEGORIAS.includes(c)) aprenderCategoria(userId, d, c);
  res.json({ ok: true });
});

finanzasRouter.get('/cuentas', (req: AuthenticatedRequest, res: Response) => {
  const userId = uid(req, res); if (!userId) return;
  const rows = db.prepare('SELECT * FROM accounts WHERE user_id = ? ORDER BY archived, created_at').all(userId) as CuentaRow[];
  res.json({ cuentas: rows.map((c) => cuentaJson(userId, c)) });
});

function leerCuenta(b: any, actual?: CuentaRow): { ok: true; v: Omit<CuentaRow, 'id' | 'created_at'> } | { ok: false; error: string } {
  const name = String(b.name ?? actual?.name ?? '').trim().slice(0, 60);
  if (!name) return { ok: false, error: 'Ponle un nombre a la cuenta.' };
  const kind = TIPOS_CUENTA.includes(b.kind) ? b.kind : actual?.kind || 'banco';
  const bank = String(b.bank ?? actual?.bank ?? '').trim().slice(0, 60);
  const color = /^#[0-9a-fA-F]{6}$/.test(String(b.color || '')) ? b.color : actual?.color || '#059669';
  let balance_ref = actual?.balance_ref ?? null;
  let balance_date = actual?.balance_date ?? null;
  if (b.balanceRef !== undefined) {
    if (b.balanceRef === null || b.balanceRef === '') { balance_ref = null; balance_date = null; }
    else {
      const n = Number(b.balanceRef);
      if (!isFinite(n) || Math.abs(n) > 1e9) return { ok: false, error: 'El saldo no es válido.' };
      balance_ref = r2(n);
      balance_date = fechaOk(b.balanceDate) ? b.balanceDate : hoy();
    }
  }
  const archived = b.archived !== undefined ? (b.archived ? 1 : 0) : actual?.archived || 0;
  return { ok: true, v: { name, kind, bank, color, balance_ref, balance_date, archived } };
}

finanzasRouter.post('/cuentas', (req: AuthenticatedRequest, res: Response) => {
  const userId = uid(req, res); if (!userId) return;
  const p = leerCuenta(req.body || {});
  if (!p.ok) { res.status(400).json({ error: p.error }); return; }
  const id = nuevoId('acc');
  db.prepare(`INSERT INTO accounts (id, user_id, name, kind, bank, color, balance_ref, balance_date, archived, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, userId, p.v.name, p.v.kind, p.v.bank, p.v.color, p.v.balance_ref, p.v.balance_date, p.v.archived, Date.now());
  res.status(201).json({ cuenta: cuentaJson(userId, db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as CuentaRow) });
});

finanzasRouter.put('/cuentas/:id', (req: AuthenticatedRequest, res: Response) => {
  const userId = uid(req, res); if (!userId) return;
  const actual = db.prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?').get(req.params.id, userId) as CuentaRow | undefined;
  if (!actual) { res.status(404).json({ error: 'Cuenta no encontrada.' }); return; }
  const p = leerCuenta(req.body || {}, actual);
  if (!p.ok) { res.status(400).json({ error: p.error }); return; }
  db.prepare(`UPDATE accounts SET name = ?, kind = ?, bank = ?, color = ?, balance_ref = ?, balance_date = ?, archived = ? WHERE id = ? AND user_id = ?`)
    .run(p.v.name, p.v.kind, p.v.bank, p.v.color, p.v.balance_ref, p.v.balance_date, p.v.archived, actual.id, userId);
  res.json({ cuenta: cuentaJson(userId, db.prepare('SELECT * FROM accounts WHERE id = ?').get(actual.id) as CuentaRow) });
});

// Borrar una cuenta NO borra sus movimientos: se quedan, solo que sin cuenta asignada
finanzasRouter.delete('/cuentas/:id', (req: AuthenticatedRequest, res: Response) => {
  const userId = uid(req, res); if (!userId) return;
  const id = cuentaDe(userId, req.params.id);
  if (!id) { res.status(404).json({ error: 'Cuenta no encontrada.' }); return; }
  db.transaction(() => {
    db.prepare('UPDATE expenses SET account_id = NULL WHERE user_id = ? AND account_id = ?').run(userId, id);
    db.prepare('UPDATE incomes SET account_id = NULL WHERE user_id = ? AND account_id = ?').run(userId, id);
    db.prepare('UPDATE traspasos SET account_id = NULL WHERE user_id = ? AND account_id = ?').run(userId, id);
    db.prepare('DELETE FROM accounts WHERE id = ? AND user_id = ?').run(id, userId);
  })();
  res.json({ ok: true });
});

// ---------------------------------------------------------------- Ingresos
interface IngresoRow { id: string; amount: number; date: string; category_id: string; description: string; account_id: string | null; import_hash: string | null; created_at: number }
const ingresoJson = (r: IngresoRow) => ({ id: r.id, amount: Number(r.amount), date: r.date, categoryId: r.category_id, description: r.description,
  accountId: r.account_id, imported: !!r.import_hash, createdAt: r.created_at });

finanzasRouter.get('/ingresos', (req: AuthenticatedRequest, res: Response) => {
  const userId = uid(req, res); if (!userId) return;
  const rows = db.prepare('SELECT * FROM incomes WHERE user_id = ? ORDER BY date DESC, created_at DESC').all(userId) as IngresoRow[];
  res.json({ ingresos: rows.map(ingresoJson) });
});

function leerIngreso(userId: string, b: any, actual?: IngresoRow) {
  const amount = b.amount !== undefined ? r2(Number(b.amount)) : actual?.amount;
  if (!(Number(amount) > 0) || Number(amount) > 1e8) return { error: 'El importe debe ser un número positivo.' };
  const date = b.date !== undefined ? b.date : actual?.date;
  if (!fechaOk(date)) return { error: 'La fecha no es válida.' };
  const description = String(b.description ?? actual?.description ?? '').trim().slice(0, MAX_DESC);
  if (!description) return { error: 'Falta la descripción.' };
  const category_id = INGRESO_CATS.includes(b.categoryId) ? b.categoryId : actual?.category_id || 'otros';
  const account_id = b.accountId !== undefined ? cuentaDe(userId, b.accountId) : actual?.account_id ?? null;
  return { v: { amount: Number(amount), date, description, category_id, account_id } };
}

finanzasRouter.post('/ingresos', (req: AuthenticatedRequest, res: Response) => {
  const userId = uid(req, res); if (!userId) return;
  const p = leerIngreso(userId, req.body || {});
  if (!p.v) { res.status(400).json({ error: p.error }); return; }
  const id = nuevoId('inc');
  db.prepare(`INSERT INTO incomes (id, user_id, amount, date, category_id, description, account_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, userId, p.v.amount, p.v.date, p.v.category_id, p.v.description, p.v.account_id, Date.now());
  res.status(201).json({ ingreso: ingresoJson(db.prepare('SELECT * FROM incomes WHERE id = ?').get(id) as IngresoRow) });
});

finanzasRouter.put('/ingresos/:id', (req: AuthenticatedRequest, res: Response) => {
  const userId = uid(req, res); if (!userId) return;
  const actual = db.prepare('SELECT * FROM incomes WHERE id = ? AND user_id = ?').get(req.params.id, userId) as IngresoRow | undefined;
  if (!actual) { res.status(404).json({ error: 'Ingreso no encontrado.' }); return; }
  const p = leerIngreso(userId, req.body || {}, actual);
  if (!p.v) { res.status(400).json({ error: p.error }); return; }
  db.prepare('UPDATE incomes SET amount = ?, date = ?, category_id = ?, description = ?, account_id = ? WHERE id = ? AND user_id = ?')
    .run(p.v.amount, p.v.date, p.v.category_id, p.v.description, p.v.account_id, actual.id, userId);
  res.json({ ingreso: ingresoJson(db.prepare('SELECT * FROM incomes WHERE id = ?').get(actual.id) as IngresoRow) });
});

finanzasRouter.delete('/ingresos/:id', (req: AuthenticatedRequest, res: Response) => {
  const userId = uid(req, res); if (!userId) return;
  const r = db.prepare('DELETE FROM incomes WHERE id = ? AND user_id = ?').run(req.params.id, userId);
  if (!r.changes) { res.status(404).json({ error: 'Ingreso no encontrado.' }); return; }
  res.json({ ok: true });
});

// ---------------------------------------------------------------- Resumen (panel central)
function resumen(userId: string, meses: number) {
  const g = db.prepare(`SELECT substr(date, 1, 7) AS m, ROUND(SUM(CASE WHEN type = 'refund' THEN -amount ELSE amount END), 2) AS t
                          FROM expenses WHERE user_id = ? GROUP BY m`).all(userId) as { m: string; t: number }[];
  const i = db.prepare('SELECT substr(date, 1, 7) AS m, ROUND(SUM(amount), 2) AS t FROM incomes WHERE user_id = ? GROUP BY m').all(userId) as { m: string; t: number }[];
  const gm = new Map(g.map((x) => [x.m, x.t]));
  const im = new Map(i.map((x) => [x.m, x.t]));
  const lista: { month: string; ingresos: number; gastos: number; ahorro: number }[] = [];
  const d = new Date(`${hoy().slice(0, 7)}-01T00:00:00Z`);
  for (let k = meses - 1; k >= 0; k--) {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - k, 1));
    const m = x.toISOString().slice(0, 7);
    const ing = im.get(m) || 0;
    const gas = gm.get(m) || 0;
    lista.push({ month: m, ingresos: ing, gastos: gas, ahorro: r2(ing - gas) });
  }
  const cats = db.prepare(`SELECT substr(date, 1, 7) AS m, category_id AS c, ROUND(SUM(CASE WHEN type = 'refund' THEN -amount ELSE amount END), 2) AS t
                             FROM expenses WHERE user_id = ? AND date >= ? GROUP BY m, c`).all(userId, `${lista[0].month}-01`) as { m: string; c: string; t: number }[];
  const icats = db.prepare(`SELECT substr(date, 1, 7) AS m, category_id AS c, ROUND(SUM(amount), 2) AS t
                              FROM incomes WHERE user_id = ? AND date >= ? GROUP BY m, c`).all(userId, `${lista[0].month}-01`) as { m: string; c: string; t: number }[];
  return { lista, cats, icats };
}

finanzasRouter.get('/resumen', (req: AuthenticatedRequest, res: Response) => {
  const userId = uid(req, res); if (!userId) return;
  const meses = Math.min(36, Math.max(3, Number(req.query.meses) || 12));
  const { lista, cats, icats } = resumen(userId, meses);
  const cuentas = (db.prepare('SELECT * FROM accounts WHERE user_id = ? AND archived = 0 ORDER BY created_at').all(userId) as CuentaRow[]).map((c) => cuentaJson(userId, c));
  const conSaldo = cuentas.filter((c) => c.balance !== null);
  const ultimos = db.prepare(`
      SELECT id, date, amount, description, category_id, account_id, CASE WHEN type = 'refund' THEN 'refund' ELSE 'expense' END AS kind, created_at FROM expenses WHERE user_id = ?
      UNION ALL
      SELECT id, date, amount, description, category_id, account_id, 'income' AS kind, created_at FROM incomes WHERE user_id = ?
      ORDER BY date DESC, created_at DESC LIMIT 10`).all(userId, userId) as any[];
  res.json({
    meses: lista,
    porCategoria: cats.map((x) => ({ month: x.m, categoryId: x.c, total: x.t })),
    ingresosPorCategoria: icats.map((x) => ({ month: x.m, categoryId: x.c, total: x.t })),
    cuentas,
    saldoTotal: conSaldo.length ? r2(conSaldo.reduce((a, c) => a + (c.balance || 0), 0)) : null,
    ultimos: ultimos.map((u) => ({ id: u.id, date: u.date, amount: Number(u.amount), description: u.description, categoryId: u.category_id, accountId: u.account_id, kind: u.kind })),
  });
});

// ---------------------------------------------------------------- Importar extracto del banco (CSV)
// Entiende los CSV que dan los bancos españoles: separador ; , o tabulador, fechas dd/mm/aaaa, importes «1.234,56»,
// una columna de importe con signo o dos columnas (cargo / abono). Primero enseña lo que ha entendido y nada se
// guarda hasta que confirmas. Lo que ya se importó antes se reconoce y no se duplica.

function separador(lineas: string[]): string {
  const cand = [';', ',', '\t', '|'];
  let mejor = ';';
  let max = 0;
  for (const s of cand) {
    const n = lineas.slice(0, 30).reduce((a, l) => a + (l.split(s).length - 1), 0);
    if (n > max) { max = n; mejor = s; }
  }
  return mejor;
}
function partir(linea: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < linea.length; i++) {
    const ch = linea[i];
    if (q) {
      if (ch === '"' && linea[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}
export function numero(v: string): number | null {
  let s = String(v || '').replace(/[−‒–—]/g, '-').replace(/[€\s ]|EUR/gi, '');
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.endsWith('-')) { neg = true; s = s.slice(0, -1); }
  if (s.startsWith('+')) s = s.slice(1);
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  const coma = s.lastIndexOf(',');
  const punto = s.lastIndexOf('.');
  if (coma >= 0 && punto >= 0) s = coma > punto ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (coma >= 0) s = /^\d{1,3}(,\d{3})+$/.test(s) && s.length > 5 && !/,\d{1,2}$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  else if (punto >= 0 && /^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return isFinite(n) ? (neg ? -n : n) : null;
}
export function fecha(v: string): string | null {
  const s = String(v || '').trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) { const f = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`; return fechaOk(f) ? f : null; }
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    const f = `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return fechaOk(f) ? f : null;
  }
  return null;
}

interface Columnas { fecha: number; concepto: number[]; importe: number; cargo: number; abono: number; estado: number; comision: number; tipo: number; divisa: number }
function columnas(cab: string[]): Columnas | null {
  const h = cab.map((x) => plano(x));
  const busca = (re: RegExp, excluir?: RegExp) => h.findIndex((x) => re.test(x) && !(excluir && excluir.test(x)));
  let f = busca(/fecha.*(operaci|transacci|compra)/);
  if (f < 0) f = busca(/^f\.? ?operaci|^fecha$|fecha/, /valor/);
  if (f < 0) f = busca(/fecha|date/);
  const concepto = h.map((x, i) => (/(concepto|descripci|detalle|movimiento|comercio|beneficiario|observaci|referencia|description|payee)/.test(x) && !/fecha|importe|saldo/.test(x) ? i : -1)).filter((i) => i >= 0);
  const importe = busca(/^importe|importe|cantidad|monto|amount/, /saldo|divisa|moneda/);
  const cargo = busca(/cargo|debe|gasto|debit|salida/);
  const abono = busca(/abono|haber|ingreso|credit|entrada/);
  if (f < 0 || (importe < 0 && (cargo < 0 || abono < 0))) return null;
  // Columnas extra de Revolut y similares: estado, comisión, tipo de movimiento y divisa
  const estado = busca(/^(estado|state|status)$/);
  const comision = busca(/^(comision|comisiones|fee|fees)$/);
  const tipo = busca(/^(tipo|type|tipo de movimiento)$/);
  const divisa = busca(/^(divisa|currency|moneda)$/);
  return { fecha: f, concepto: concepto.length ? concepto.slice(0, 2) : [], importe, cargo, abono, estado, comision, tipo, divisa };
}

interface FilaImport { n: number; fecha: string; concepto: string; importe: number; tipo: 'expense' | 'refund' | 'income'; categoria: string; sugerida?: string; hash: string; estado: 'nuevo' | 'ya_importado' | 'posible_manual' | 'traspaso'; nota: string; manualId?: string;
  convertir?: { tabla: 'expenses' | 'incomes'; id: string; modo: 'mismo' | 'contrapartida' } }
// Compras con tarjeta, bizums y recibos no se toman por traspaso solo porque coincida el importe
const NO_EMPAREJAR = /bizum|compra|tarj|card|pago con tarjeta|recibo|domicilia|adeudo|comision|cuota/;
const euroTxt = (n: number) => `${n.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

function analizar(userId: string, accountId: string, texto: string): { filas: FilaImport[]; ignoradas: number; error?: string } {
  const lineas = texto.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lineas.length < 2) return { filas: [], ignoradas: 0, error: 'El archivo está vacío o no es un CSV.' };
  const sep = separador(lineas);
  let cab = -1;
  let col: Columnas | null = null;
  for (let i = 0; i < Math.min(25, lineas.length); i++) {
    col = columnas(partir(lineas[i], sep));
    if (col) { cab = i; break; }
  }
  if (!col) return { filas: [], ignoradas: 0, error: 'No encuentro las columnas de fecha e importe. Comprueba que el archivo tiene una fila de títulos (Fecha, Concepto, Importe…).' };
  const vistos = new Map<string, number>();
  const filas: FilaImport[] = [];
  let ignoradas = 0;
  const yaHash = db.prepare('SELECT 1 FROM expenses WHERE user_id = ? AND import_hash = ? UNION ALL SELECT 1 FROM incomes WHERE user_id = ? AND import_hash = ? LIMIT 1');
  const manual = db.prepare(`SELECT id, description, date FROM expenses WHERE user_id = ? AND import_hash IS NULL AND (account_id IS NULL OR account_id = ?)
                               AND ABS(amount - ?) < 0.005 AND date BETWEEN date(?, '-3 days') AND date(?, '+3 days') AND type = ? ORDER BY ABS(julianday(date) - julianday(?)) LIMIT 1`);
  const manualIng = db.prepare(`SELECT id, description, date FROM incomes WHERE user_id = ? AND import_hash IS NULL AND (account_id IS NULL OR account_id = ?)
                                  AND ABS(amount - ?) < 0.005 AND date BETWEEN date(?, '-3 days') AND date(?, '+3 days') ORDER BY ABS(julianday(date) - julianday(?)) LIMIT 1`);
  // Dinero que pasa entre tus cuentas (p. ej. del Santander a Revolut): no es gasto ni ingreso
  const GENERICAS = new Set(['cuenta', 'cuentas', 'tarjeta', 'nomina', 'ahorro', 'ahorros', 'banco', 'principal', 'corriente', 'credito', 'debito', 'efectivo', 'personal', 'online', 'comun']);
  const otras = (db.prepare('SELECT name, bank FROM accounts WHERE user_id = ? AND id != ?').all(userId, accountId) as { name: string; bank: string }[])
    .flatMap((a) => plano(`${a.name} ${a.bank || ''}`).split(/[^a-z0-9]+/))
    .filter((w) => w.length >= 4 && !GENERICAS.has(w));
  const propia = db.prepare('SELECT name, bank FROM accounts WHERE id = ?').get(accountId) as { name: string; bank: string } | undefined;
  const mias = new Set(plano(`${propia?.name || ''} ${propia?.bank || ''}`).split(/[^a-z0-9]+/));
  // La propia cuenta no cuenta: en el Excel de Revolut casi todo pone «Revolut»
  const claves = [...new Set([...otras, 'revolut', 'n26', 'wise', 'bunq', 'trade republic', 'myinvestor', 'indexa', 'vivid money'])].filter((k) => !mias.has(k));
  const esTraspaso = (texto: string, tipoMov: string) =>
    /recarga|top.?up|intercambio|exchange|transfer.*entre|traspaso/.test(tipoMov) ||
    /traspaso|entre (mis )?cuentas|cuenta propia|top.?up/.test(texto) ||
    claves.some((k) => new RegExp(`(^|[^a-z0-9])${k}([^a-z0-9]|$)`).test(texto));
  // La otra mitad de un traspaso: ya registrada como traspaso, o importada antes como gasto/ingreso en otra cuenta tuya
  const yaTras = db.prepare('SELECT 1 FROM traspasos WHERE user_id = ? AND import_hash = ? LIMIT 1');
  const ventana = `AND ABS(amount - ?) < 0.005 AND date BETWEEN date(?, '-3 days') AND date(?, '+3 days') ORDER BY ABS(julianday(date) - julianday(?)) LIMIT 1`;
  const parTras = db.prepare(`SELECT account_id, date FROM traspasos WHERE user_id = ? AND account_id IS NOT NULL AND account_id != ? AND sentido = ? ${ventana}`);
  const movOtraG = db.prepare(`SELECT id, description, date, account_id FROM expenses WHERE user_id = ? AND account_id IS NOT NULL AND account_id != ? AND type = 'expense' ${ventana}`);
  const movOtraI = db.prepare(`SELECT id, description, date, account_id FROM incomes WHERE user_id = ? AND account_id IS NOT NULL AND account_id != ? ${ventana}`);
  const nombres = new Map((db.prepare('SELECT id, name FROM accounts WHERE user_id = ?').all(userId) as { id: string; name: string }[]).map((a) => [a.id, a.name]));
  const nombreDe = (id: string) => nombres.get(id) || 'otra cuenta';
  for (let i = cab + 1; i < lineas.length && filas.length < 5000; i++) {
    const c = partir(lineas[i], sep);
    const f = fecha(c[col.fecha] || '');
    let imp: number | null = null;
    if (col.importe >= 0) imp = numero(c[col.importe] || '');
    if (imp === null && col.cargo >= 0 && col.abono >= 0) {
      const ca = numero(c[col.cargo] || '');
      const ab = numero(c[col.abono] || '');
      if (ca) imp = -Math.abs(ca); else if (ab) imp = Math.abs(ab);
    }
    if (!f || imp === null || imp === 0) { ignoradas++; continue; }
    // Revolut: lo revertido, rechazado o pendiente no es un gasto real
    if (col.estado >= 0 && /revert|declin|rechaz|fallid|fail|cancel|pendient|pending/.test(plano(c[col.estado] || ''))) { ignoradas++; continue; }
    if (col.comision >= 0) { const fee = numero(c[col.comision] || ''); if (fee) imp -= Math.abs(fee); }
    let concepto = (col.concepto.length ? col.concepto.map((k) => c[k] || '').filter(Boolean).join(' · ') : '').replace(/\s+/g, ' ').trim().slice(0, 190) || 'Movimiento del banco';
    const div = col.divisa >= 0 ? String(c[col.divisa] || '').trim().toUpperCase() : '';
    if (div && div !== 'EUR' && /^[A-Z]{3}$/.test(div)) concepto += ` (${div})`;
    const tipoMov = col.tipo >= 0 ? plano(c[col.tipo] || '') : '';
    const importe = r2(Math.abs(imp));
    const pc = plano(concepto);
    const tipo: FilaImport['tipo'] = imp < 0 ? 'expense' : /devoluci|reembols|anulaci|abono compra|retrocesi/.test(pc) ? 'refund' : 'income';
    const clave = `${accountId}|${f}|${imp.toFixed(2)}|${pc}`;
    const rep = (vistos.get(clave) || 0) + 1;
    vistos.set(clave, rep);
    const hash = crypto.createHash('sha1').update(`${clave}|${rep}`).digest('hex').slice(0, 24);
    let categoria = 'otros';
    if (tipo === 'expense') categoria = deducirCategoria(userId, concepto).categoria;
    else if (tipo === 'income') categoria = /nomina|salario|sueldo|payroll/.test(pc) ? 'nomina' : /bizum/.test(pc) ? 'bizum' : /interes|rendimiento|remunera/.test(pc) ? 'intereses' : 'otros';
    let estado: FilaImport['estado'] = 'nuevo';
    let nota = '';
    let manualId: string | undefined;
    let convertir: FilaImport['convertir'];
    if (yaHash.get(userId, hash, userId, hash)) { estado = 'ya_importado'; nota = 'Ya estaba importado'; }
    else if (yaTras.get(userId, hash)) { estado = 'ya_importado'; nota = 'Traspaso ya registrado'; }
    else {
      const sale = imp < 0;
      const porTexto = esTraspaso(pc, tipoMov);
      // Compras con tarjeta y bizums no se emparejan solo por importe: sería fácil confundirlos
      const emparejable = porTexto || !NO_EMPAREJAR.test(`${pc} ${tipoMov}`);
      const otraMitad = emparejable ? (parTras.get(userId, accountId, sale ? 'entra' : 'sale', importe, f, f, f) as { account_id: string; date: string } | undefined) : undefined;
      const contra = emparejable && !otraMitad
        ? ((sale ? movOtraI : movOtraG).get(userId, accountId, importe, f, f, f) as { id: string; description: string; date: string; account_id: string } | undefined)
        : undefined;
      const contraOk = contra && (porTexto || !NO_EMPAREJAR.test(plano(contra.description))) ? contra : undefined;
      const m = (tipo === 'income' ? manualIng.get(userId, accountId, importe, f, f, f) : manual.get(userId, accountId, importe, f, f, tipo, f)) as { id: string; description: string; date: string } | undefined;
      const fd = (d: string) => d.split('-').reverse().join('/');
      if (otraMitad) {
        estado = 'traspaso';
        nota = `Traspaso: coincide con ${euroTxt(importe)} que ${sale ? 'entraron en' : 'salieron de'} ${nombreDe(otraMitad.account_id)} el ${fd(otraMitad.date)}. No cuenta como gasto ni ingreso.`;
      } else if (contraOk) {
        estado = 'traspaso';
        convertir = { tabla: sale ? 'incomes' : 'expenses', id: contraOk.id, modo: 'contrapartida' };
        nota = `Traspaso: coincide con «${contraOk.description}» de ${nombreDe(contraOk.account_id)} (${fd(contraOk.date)}). Ese ${sale ? 'ingreso' : 'gasto'} también pasará a traspaso para no contarlo dos veces.`;
      } else if (porTexto) {
        estado = 'traspaso';
        nota = 'Dinero entre tus cuentas: no cuenta como gasto ni ingreso. Márcalo si sí lo es.';
      } else if (m) { estado = 'posible_manual'; manualId = m.id; nota = `Ya lo tenías apuntado: «${m.description}» (${fd(m.date)}). Se enlaza en vez de repetirlo.`; }
      // Si este mismo traspaso lo habías apuntado como gasto (p. ej. «Revolut» con el bot), se quita de gastos
      if (estado === 'traspaso' && !convertir && m && esTraspaso(plano(m.description), '')) {
        convertir = { tabla: tipo === 'income' ? 'incomes' : 'expenses', id: m.id, modo: 'mismo' };
        nota += ` Tu apunte «${m.description}» (${fd(m.date)}) se quitará de ${tipo === 'income' ? 'ingresos' : 'gastos'}.`;
      }
    }
    filas.push({ n: i + 1, fecha: f, concepto, importe, tipo, categoria, sugerida: categoria, hash, estado, nota, manualId, convertir });
  }
  return { filas, ignoradas };
}

finanzasRouter.post('/importar/previsualizar', (req: AuthenticatedRequest, res: Response) => {
  const userId = uid(req, res); if (!userId) return;
  const accountId = cuentaDe(userId, req.body?.accountId);
  if (!accountId) { res.status(400).json({ error: 'Elige primero a qué cuenta pertenece el extracto.' }); return; }
  const texto = String(req.body?.texto || '');
  if (texto.length > 5_000_000) { res.status(413).json({ error: 'El archivo es demasiado grande.' }); return; }
  const r = analizar(userId, accountId, texto);
  if (r.error) { res.status(400).json({ error: r.error }); return; }
  res.json(r);
});

finanzasRouter.post('/importar/confirmar', async (req: AuthenticatedRequest, res: Response) => {
  const userId = uid(req, res); if (!userId) return;
  const accountId = cuentaDe(userId, req.body?.accountId);
  if (!accountId) { res.status(400).json({ error: 'Cuenta no válida.' }); return; }
  const filas = Array.isArray(req.body?.filas) ? req.body.filas.slice(0, 5000) : [];
  const enlazar = Array.isArray(req.body?.enlazar) ? req.body.enlazar.slice(0, 5000) : [];
  const traspasos = Array.isArray(req.body?.traspasos) ? req.body.traspasos.slice(0, 5000) : [];
  if (!filas.length && !enlazar.length && !traspasos.length) { res.status(400).json({ error: 'No hay movimientos que importar.' }); return; }
  await runSafetyBackup('importar-extracto');
  const ya = db.prepare('SELECT 1 FROM expenses WHERE user_id = ? AND import_hash = ? UNION ALL SELECT 1 FROM incomes WHERE user_id = ? AND import_hash = ? LIMIT 1');
  const insG = db.prepare(`INSERT INTO expenses (id, user_id, amount, date, category_id, description, payment_method, type, created_at, account_id, import_hash)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insI = db.prepare(`INSERT INTO incomes (id, user_id, amount, date, category_id, description, account_id, import_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let gastos = 0, ingresos = 0, saltados = 0, enlazados = 0, nTraspasos = 0, reclasificados = 0;
  const yaT = db.prepare('SELECT 1 FROM traspasos WHERE user_id = ? AND import_hash = ? LIMIT 1');
  const insT = db.prepare(`INSERT INTO traspasos (id, user_id, account_id, sentido, amount, date, description, import_hash, origen, created_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  // Lo que ya habías apuntado (a mano o con el bot) se marca como importado y se asigna a la cuenta
  const enlG = db.prepare('UPDATE expenses SET import_hash = ?, account_id = COALESCE(account_id, ?) WHERE id = ? AND user_id = ? AND import_hash IS NULL');
  const enlI = db.prepare('UPDATE incomes SET import_hash = ?, account_id = COALESCE(account_id, ?) WHERE id = ? AND user_id = ? AND import_hash IS NULL');
  db.transaction(() => {
    for (const e of enlazar) {
      const hash = String(e?.hash || '');
      if (!/^[0-9a-f]{24}$/.test(hash) || typeof e?.manualId !== 'string' || ya.get(userId, hash, userId, hash)) continue;
      enlazados += (e.tipo === 'income' ? enlI : enlG).run(hash, accountId, e.manualId, userId).changes;
    }
    // Traspasos entre tus cuentas: se guardan aparte. Si había un apunte que era la otra mitad (o el mismo
    // movimiento apuntado con el bot), se pasa a traspaso; el apunte original queda guardado en "origen".
    for (const t of traspasos) {
      const hash = String(t?.hash || '');
      const importe = r2(Number(t?.importe));
      const desc = String(t?.concepto || '').trim().slice(0, MAX_DESC);
      if (!/^[0-9a-f]{24}$/.test(hash) || !fechaOk(t?.fecha) || !(importe > 0) || !desc || yaT.get(userId, hash) || ya.get(userId, hash, userId, hash)) continue;
      const sentido = t.tipo === 'expense' ? 'sale' : 'entra';
      let origen: string | null = null;
      const cv = t?.convertir;
      if (cv && (cv.tabla === 'expenses' || cv.tabla === 'incomes') && typeof cv.id === 'string') {
        const fila = db.prepare(`SELECT * FROM ${cv.tabla} WHERE id = ? AND user_id = ?`).get(cv.id, userId) as any;
        const cerca = fila && Math.abs(Number(fila.amount) - importe) < 0.005 && Math.abs((Date.parse(fila.date) - Date.parse(t.fecha)) / 86400000) <= 3;
        if (cerca && cv.modo === 'contrapartida' && fila.account_id && fila.account_id !== accountId) {
          insT.run(nuevoId('tra'), userId, fila.account_id, sentido === 'sale' ? 'entra' : 'sale', importe, fila.date, fila.description, fila.import_hash, JSON.stringify({ tabla: cv.tabla, fila }), Date.now());
          db.prepare(`DELETE FROM ${cv.tabla} WHERE id = ? AND user_id = ?`).run(cv.id, userId);
          reclasificados++;
        } else if (cerca && cv.modo === 'mismo' && (!fila.account_id || fila.account_id === accountId) && !fila.import_hash) {
          origen = JSON.stringify({ tabla: cv.tabla, fila });
          db.prepare(`DELETE FROM ${cv.tabla} WHERE id = ? AND user_id = ?`).run(cv.id, userId);
          reclasificados++;
        }
      }
      insT.run(nuevoId('tra'), userId, accountId, sentido, importe, t.fecha, desc, hash, origen, Date.now());
      nTraspasos++;
    }
    let k = 0;
    for (const f of filas) {
      const hash = String(f?.hash || '');
      const importe = r2(Number(f?.importe));
      const desc = String(f?.concepto || '').trim().slice(0, MAX_DESC);
      if (!/^[0-9a-f]{24}$/.test(hash) || !fechaOk(f?.fecha) || !(importe > 0) || !desc || ya.get(userId, hash, userId, hash) || yaT.get(userId, hash)) { saltados++; continue; }
      const ts = Date.now() + k++;
      if (f.tipo === 'income') {
        insI.run(nuevoId('inc'), userId, importe, f.fecha, INGRESO_CATS.includes(f.categoria) ? f.categoria : 'otros', desc, accountId, hash, ts);
        ingresos++;
      } else {
        const tipo = f.tipo === 'refund' ? 'refund' : 'expense';
        const metodo = /bizum/i.test(desc) ? 'bizum' : /transf/i.test(desc) ? 'transferencia' : 'tarjeta';
        insG.run(nuevoId('exp-imp'), userId, importe, f.fecha, CATEGORIAS.includes(f.categoria) ? f.categoria : 'otros', desc, metodo, tipo, ts, accountId, hash);
        // Si cambiaste la categoría que proponía la app, la recuerda para ese comercio
        if (tipo === 'expense' && typeof f.sugerida === 'string' && f.categoria !== f.sugerida) aprenderCategoria(userId, desc, f.categoria);
        gastos++;
      }
    }
  })();
  res.json({ gastos, ingresos, saltados, enlazados, traspasos: nTraspasos, reclasificados });
});

// ---------------------------------------------------------------- Preguntar a la IA local
const OLLAMA = (process.env.OLLAMA_URL || 'http://ollama:11434').replace(/\/$/, '');
const MODELO = process.env.OLLAMA_MODEL || 'llama3.2';
const NOMBRE_CAT: Record<string, string> = { vivienda: 'Vivienda', alimentacion: 'Alimentación', transporte: 'Transporte', ocio: 'Ocio', salud: 'Salud', educacion: 'Educación', compras: 'Compras', suscripciones: 'Suscripciones', cuidado: 'Cuidado personal', otros: 'Otros',
  nomina: 'Nómina', extra: 'Extra', bizum: 'Bizum', intereses: 'Intereses' };
const MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const nombreMes = (m: string) => `${MES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const eur = (n: number) => `${n.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const GENERICAS = new Set(['cuanto', 'cuantos', 'cuanta', 'gaste', 'gastado', 'gasto', 'gastos', 'gastar', 'mes', 'meses', 'este', 'esta', 'ultimo', 'ultimos', 'ano', 'semana',
  'dinero', 'total', 'como', 'donde', 'cual', 'cuales', 'tengo', 'llevo', 'ahorro', 'ahorrado', 'ingresos', 'ingreso', 'gane', 'ganado', 'pasado', 'anterior', 'dime', 'puedo',
  'debo', 'mucho', 'poco', 'cosas', 'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre', 'hoy', 'ayer',
  'categoria', 'categorias', 'cuenta', 'cuentas', 'saldo', 'banco', 'mas', 'menos', 'comparado', 'respecto', 'entre', 'desde', 'hasta', 'todo', 'todos', 'mis', 'han', 'sido', 'hay']);

export function contexto(userId: string, pregunta: string): string {
  const { lista, cats, icats } = resumen(userId, 12);
  const L: string[] = [`Hoy es ${hoy()}.`, '', 'MESES (ingresos / gastos netos / ahorro):'];
  for (const m of lista) if (m.ingresos || m.gastos) L.push(`- ${nombreMes(m.month)}: ingresos ${eur(m.ingresos)}, gastos ${eur(m.gastos)}, ahorro ${eur(m.ahorro)}`);
  L.push('', 'GASTOS POR CATEGORÍA Y MES (últimos 6 meses):');
  for (const m of lista.slice(-6)) {
    const c = cats.filter((x) => x.m === m.month && x.t).sort((a, b) => b.t - a.t);
    if (c.length) L.push(`- ${nombreMes(m.month)}: ${c.map((x) => `${NOMBRE_CAT[x.c] || x.c} ${eur(x.t)}`).join(', ')}`);
  }
  const ic = icats.filter((x) => lista.slice(-6).some((m) => m.month === x.m));
  if (ic.length) {
    L.push('', 'INGRESOS POR TIPO Y MES:');
    for (const m of lista.slice(-6)) {
      const c = ic.filter((x) => x.m === m.month);
      if (c.length) L.push(`- ${nombreMes(m.month)}: ${c.map((x) => `${NOMBRE_CAT[x.c] || x.c} ${eur(x.t)}`).join(', ')}`);
    }
  }
  const top = db.prepare(`SELECT description AS d, COUNT(*) AS n, ROUND(SUM(amount), 2) AS t FROM expenses
                            WHERE user_id = ? AND type = 'expense' AND date >= date(?, '-90 days') GROUP BY lower(description) ORDER BY t DESC LIMIT 12`).all(userId, hoy()) as { d: string; n: number; t: number }[];
  if (top.length) { L.push('', 'DONDE MÁS SE HA GASTADO (últimos 90 días):'); for (const x of top) L.push(`- ${x.d}: ${eur(x.t)} en ${x.n} pago(s)`); }
  const cuentas = (db.prepare('SELECT * FROM accounts WHERE user_id = ? AND archived = 0').all(userId) as CuentaRow[]).map((c) => cuentaJson(userId, c));
  if (cuentas.length) { L.push('', 'CUENTAS:'); for (const c of cuentas) L.push(`- ${c.name}${c.bank ? ` (${c.bank})` : ''}: ${c.balance === null ? 'saldo desconocido' : `saldo ${eur(c.balance)}`}`); }
  // Búsqueda exacta de lo que nombre la pregunta («Mercadona», «gasolina»…), ya sumado: el modelo no tiene que sumar
  const claves = [...new Set(palabras(pregunta).filter((w) => w.length >= 4 && !GENERICAS.has(w)))].slice(0, 4);
  for (const w of claves) {
    const filas = db.prepare(`SELECT date, amount, description, type, 'g' AS k FROM expenses WHERE user_id = ? UNION ALL SELECT date, amount, description, 'income', 'i' FROM incomes WHERE user_id = ?`)
      .all(userId, userId) as { date: string; amount: number; description: string; type: string }[];
    const hit = filas.filter((f) => plano(f.description).includes(w) || plano(NOMBRE_CAT[w] || '').includes(w));
    const porCat = cats.filter((x) => plano(NOMBRE_CAT[x.c] || '').startsWith(w.slice(0, 5)));
    if (hit.length) {
      const pm = new Map<string, number>();
      for (const f of hit) pm.set(f.date.slice(0, 7), r2((pm.get(f.date.slice(0, 7)) || 0) + (f.type === 'refund' ? -f.amount : f.amount)));
      const total = r2(hit.reduce((a, f) => a + (f.type === 'refund' ? -f.amount : f.amount), 0));
      L.push('', `MOVIMIENTOS QUE CONTIENEN «${w}»: ${hit.length}, total ${eur(total)}. Por mes: ${[...pm].sort().map(([m, t]) => `${nombreMes(m)} ${eur(t)}`).join(', ')}`);
    } else if (!porCat.length) L.push('', `No hay ningún movimiento que contenga «${w}».`);
  }
  const ult = db.prepare(`SELECT date, amount, description, CASE WHEN type = 'refund' THEN 'devolución' ELSE 'gasto' END AS k FROM expenses WHERE user_id = ?
                          UNION ALL SELECT date, amount, description, 'ingreso' FROM incomes WHERE user_id = ? ORDER BY date DESC LIMIT 15`).all(userId, userId) as any[];
  if (ult.length) { L.push('', 'ÚLTIMOS MOVIMIENTOS:'); for (const u of ult) L.push(`- ${u.date} ${u.k} ${eur(u.amount)} ${u.description}`); }
  return L.join('\n');
}

finanzasRouter.post('/preguntar', async (req: AuthenticatedRequest, res: Response) => {
  const userId = uid(req, res); if (!userId) return;
  const pregunta = String(req.body?.pregunta || '').trim().slice(0, 300);
  if (!pregunta) { res.status(400).json({ error: 'Escribe una pregunta.' }); return; }
  const datos = contexto(userId, pregunta);
  const sistema = 'Eres el asistente de finanzas personales de una sola persona. Responde SIEMPRE en español, en 1 a 4 frases, de forma clara y cercana. ' +
    'Usa ÚNICAMENTE los datos que te doy: no inventes cifras ni movimientos. Si los datos no bastan para responder, dilo y sugiere qué apuntar o importar. ' +
    'Copia las cifras tal cual aparecen; si tienes que comparar, di la diferencia. No des recomendaciones de inversión ni de productos financieros.';
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 150_000);
  try {
    const r = await fetch(`${OLLAMA}/api/chat`, {
      method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: MODELO, stream: false, keep_alive: '1h', options: { temperature: 0.1, num_predict: 300, num_ctx: 4096 },
        messages: [{ role: 'system', content: sistema }, { role: 'user', content: `DATOS:\n${datos}\n\nPREGUNTA: ${pregunta}` }] }),
    });
    if (!r.ok) throw new Error(`Ollama ${r.status}`);
    const j = (await r.json()) as { message?: { content?: string } };
    const respuesta = String(j.message?.content || '').trim();
    if (!respuesta) throw new Error('vacía');
    res.json({ respuesta });
  } catch (e: any) {
    console.error('[Preguntar]', e?.message || e);
    res.status(503).json({ error: e?.name === 'AbortError' ? 'La IA ha tardado demasiado. Prueba otra vez en un momento.' : 'La IA del mini PC no responde ahora mismo.' });
  } finally {
    clearTimeout(t);
  }
});

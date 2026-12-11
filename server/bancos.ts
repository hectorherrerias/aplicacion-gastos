import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import jwt from 'jsonwebtoken';
import { db } from './db';
import { authMiddleware, AuthenticatedRequest } from './auth';
import { CATEGORIAS, deducirCategoria, plano } from './routes/internal';

// Bancos conectados por open banking (Enable Banking, regulado por PSD2). SOLO LECTURA: saldos y movimientos.
// - La clave privada vive en el mini PC (secrets/, fuera de git) y nunca sale de él.
// - Tu contraseña del banco no pasa por aquí: el permiso se da en la web de tu banco.
// - Sin ti delante, los bancos permiten 4 consultas al día: se sincroniza cada 6 horas (y cuando pulsas «Sincronizar»).

const API = (process.env.ENABLEBANKING_URL || 'https://api.enablebanking.com').replace(/\/$/, '');
const APP_ID = process.env.ENABLEBANKING_APP_ID || '';
const KEY_FILE = process.env.ENABLEBANKING_KEY || '/app/secrets/enablebanking.pem';
const REDIRECT = process.env.ENABLEBANKING_REDIRECT || 'https://jarvis-lab.taile58928.ts.net:8001/api/bancos/vuelta';
const PAIS = process.env.ENABLEBANKING_COUNTRY || 'ES';
const CADA = 6 * 3600 * 1000;
const MAX_DIAS_CONSENT = 180;

const r2 = (n: number) => Math.round(n * 100) / 100;
const hoy = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
const nuevoId = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
const masDias = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

let clave: string | null = null;
export function configurado(): boolean {
  if (!APP_ID) return false;
  if (clave) return true;
  try {
    clave = fs.readFileSync(KEY_FILE, 'utf8');
    return clave.includes('PRIVATE KEY');
  } catch {
    return false;
  }
}

class ErrorBanco extends Error {
  constructor(public status: number, public codigo: string, mensaje: string) { super(mensaje); }
}

type Psu = Record<string, string> | undefined;
async function eb<T>(ruta: string, opciones: { metodo?: string; cuerpo?: unknown; psu?: Psu } = {}): Promise<T> {
  if (!configurado()) throw new ErrorBanco(503, 'NO_CONFIGURADO', 'La conexión con los bancos aún no está configurada.');
  const token = jwt.sign({ iss: 'enablebanking.com', aud: 'api.enablebanking.com' }, clave as string, { algorithm: 'RS256', keyid: APP_ID, expiresIn: 3600 });
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 60_000);
  try {
    const r = await fetch(`${API}${ruta}`, {
      method: opciones.metodo || 'GET',
      signal: ctrl.signal,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json', ...(opciones.psu || {}) },
      body: opciones.cuerpo === undefined ? undefined : JSON.stringify(opciones.cuerpo),
    });
    const texto = await r.text();
    let j: any = {};
    try { j = texto ? JSON.parse(texto) : {}; } catch { j = {}; }
    if (!r.ok) throw new ErrorBanco(r.status, String(j.error || j.code || r.status), String(j.message || j.detail || j.error_description || `Error ${r.status} del servicio de bancos`));
    return j as T;
  } catch (e: any) {
    if (e instanceof ErrorBanco) throw e;
    throw new ErrorBanco(504, 'RED', e?.name === 'AbortError' ? 'El banco ha tardado demasiado en responder.' : 'No se pudo contactar con el servicio de bancos.');
  } finally {
    clearTimeout(t);
  }
}

// Cabeceras de «el usuario está delante» (solo cuando lo pide él): así no cuenta para el límite de 4 al día
const psuDe = (req: Request): Psu => ({
  'Psu-Ip-Address': String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || '127.0.0.1',
  'Psu-User-Agent': String(req.headers['user-agent'] || 'GastosPro').slice(0, 200),
});

// ------------------------------------------------------------------ Lista de bancos (se guarda 12 h)
interface Aspsp { name: string; country: string; logo?: string; psu_types?: string[]; maximum_consent_validity?: number; beta?: boolean }
let cacheBancos: { t: number; lista: Aspsp[] } | null = null;
async function listaBancos(): Promise<Aspsp[]> {
  if (cacheBancos && Date.now() - cacheBancos.t < 12 * 3600 * 1000) return cacheBancos.lista;
  const r = await eb<{ aspsps: Aspsp[] }>(`/aspsps?country=${PAIS}&service=AIS`);
  const lista = (r.aspsps || []).map((a) => ({ name: a.name, country: a.country, logo: a.logo, psu_types: a.psu_types, maximum_consent_validity: a.maximum_consent_validity, beta: a.beta }));
  cacheBancos = { t: Date.now(), lista };
  return lista;
}
function diasPermiso(a?: Aspsp): number {
  const s = Number(a?.maximum_consent_validity || 0);
  const d = s > 0 ? Math.floor(s / 86400) : 90;
  return Math.max(1, Math.min(MAX_DIAS_CONSENT, d));
}

// ------------------------------------------------------------------ Sincronizar
interface Tx {
  entry_reference?: string | null;
  transaction_id?: string | null;
  transaction_amount: { amount: string; currency: string };
  credit_debit_indicator: 'CRDT' | 'DBIT';
  status?: string;
  booking_date?: string | null;
  value_date?: string | null;
  transaction_date?: string | null;
  remittance_information?: string[] | null;
  creditor?: { name?: string | null } | null;
  debtor?: { name?: string | null } | null;
  bank_transaction_code?: { description?: string | null } | null;
  note?: string | null;
}
interface Enlace { id: string; user_id: string; session_id: string; aspsp_name: string; aspsp_country: string; valid_until: string | null; status: string; last_sync: number | null }
interface CuentaBanco { uid: string; link_id: string; user_id: string; account_id: string | null; last_sync: number | null; name: string | null; iban_tail: string | null }

const esFecha = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
function concepto(t: Tx): string {
  const otro = t.credit_debit_indicator === 'DBIT' ? t.creditor?.name : t.debtor?.name;
  const partes = [otro, ...(t.remittance_information || []), t.note, t.bank_transaction_code?.description]
    .map((x) => String(x || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const unicas: string[] = [];
  for (const p of partes) {
    // Si un texto contiene a otro, se queda el más largo ("DEVOLUCION AMAZON" mejor que "AMAZON")
    const i = unicas.findIndex((u) => plano(u).includes(plano(p)) || plano(p).includes(plano(u)));
    if (i < 0) unicas.push(p);
    else if (plano(p).length > plano(unicas[i]).length) unicas[i] = p;
  }
  return (unicas.slice(0, 2).join(' · ') || 'Movimiento del banco').slice(0, 200);
}
function categoriaIngreso(pc: string) {
  return /nomina|salario|sueldo|payroll/.test(pc) ? 'nomina' : /bizum/.test(pc) ? 'bizum' : /interes|rendimiento|remunera/.test(pc) ? 'intereses' : 'otros';
}

export interface Resultado { nuevos: number; enlazados: number; ingresos: number; cuentas: number }

async function sincronizarCuenta(link: Enlace, cb: CuentaBanco, psu: Psu): Promise<Resultado> {
  const res: Resultado = { nuevos: 0, enlazados: 0, ingresos: 0, cuentas: 1 };
  const userId = link.user_id;
  const desde = cb.last_sync ? masDias(new Date(cb.last_sync).toISOString().slice(0, 10), -10) : masDias(hoy(), -89);
  const txs: Tx[] = [];
  let cont: string | null = null;
  let vueltas = 0;
  let fechaDesde = desde;
  for (;;) {
    const q = new URLSearchParams({ date_from: fechaDesde });
    if (cont) q.set('continuation_key', cont);
    let r: { transactions?: Tx[]; continuation_key?: string | null };
    try {
      r = await eb(`/accounts/${encodeURIComponent(cb.uid)}/transactions?${q}`, { psu });
    } catch (e: any) {
      // Algunos bancos no dan 90 días sin volver a identificarte: se reintenta con menos
      if (!cb.last_sync && !cont && e instanceof ErrorBanco && e.status === 422 && fechaDesde !== masDias(hoy(), -30)) {
        fechaDesde = masDias(hoy(), -30);
        continue;
      }
      throw e;
    }
    txs.push(...(r.transactions || []));
    cont = r.continuation_key || null;
    if (!cont || ++vueltas > 50) break;
  }

  const ya = db.prepare('SELECT 1 FROM expenses WHERE user_id = ? AND import_hash = ? UNION ALL SELECT 1 FROM incomes WHERE user_id = ? AND import_hash = ? LIMIT 1');
  const manualG = db.prepare(`SELECT id FROM expenses WHERE user_id = ? AND import_hash IS NULL AND (account_id IS NULL OR account_id = ?) AND type = ?
                                AND ABS(amount - ?) < 0.005 AND date BETWEEN date(?, '-3 days') AND date(?, '+3 days') LIMIT 2`);
  const manualI = db.prepare(`SELECT id FROM incomes WHERE user_id = ? AND import_hash IS NULL AND (account_id IS NULL OR account_id = ?)
                                AND ABS(amount - ?) < 0.005 AND date BETWEEN date(?, '-3 days') AND date(?, '+3 days') LIMIT 2`);
  const insG = db.prepare(`INSERT INTO expenses (id, user_id, amount, date, category_id, description, payment_method, type, created_at, account_id, import_hash)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insI = db.prepare('INSERT INTO incomes (id, user_id, amount, date, category_id, description, account_id, import_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const vistos = new Map<string, number>();
  db.transaction(() => {
    let k = 0;
    for (const t of txs) {
      if (t.status && t.status !== 'BOOK') continue; // los pendientes cambian: se cogen cuando el banco los asienta
      const fecha = [t.booking_date, t.value_date, t.transaction_date].find(esFecha);
      const bruto = Number(t.transaction_amount?.amount);
      if (!fecha || !isFinite(bruto) || bruto === 0) continue;
      const importe = r2(Math.abs(bruto));
      const salida = t.credit_debit_indicator ? t.credit_debit_indicator === 'DBIT' : bruto < 0;
      const desc = concepto(t);
      const pc = plano(desc);
      let base = t.entry_reference ? `ref|${t.entry_reference}` : `${fecha}|${salida ? 'D' : 'C'}|${importe.toFixed(2)}|${pc}`;
      if (!t.entry_reference) {
        const n = (vistos.get(base) || 0) + 1;
        vistos.set(base, n);
        base += `|${n}`;
      }
      const hash = crypto.createHash('sha1').update(`eb|${cb.uid}|${base}`).digest('hex').slice(0, 24);
      if (ya.get(userId, hash, userId, hash)) continue;
      const tipo = salida ? 'expense' : /devoluci|reembols|anulaci|abono compra|retrocesi/.test(pc) ? 'refund' : 'income';
      // ¿Ya lo apuntaste tú (a mano o con el bot)? Si hay uno y solo uno igual, se enlaza en vez de duplicarlo
      const iguales = (tipo === 'income' ? manualI.all(userId, cb.account_id, importe, fecha, fecha) : manualG.all(userId, cb.account_id, tipo, importe, fecha, fecha)) as { id: string }[];
      if (iguales.length === 1) {
        db.prepare(`UPDATE ${tipo === 'income' ? 'incomes' : 'expenses'} SET import_hash = ?, account_id = COALESCE(account_id, ?) WHERE id = ?`).run(hash, cb.account_id, iguales[0].id);
        res.enlazados++;
        continue;
      }
      const ts = Date.now() + k++;
      if (tipo === 'income') {
        insI.run(nuevoId('inc'), userId, importe, fecha, categoriaIngreso(pc), desc, cb.account_id, hash, ts);
        res.ingresos++;
      } else {
        const cat = tipo === 'refund' ? 'otros' : deducirCategoria(userId, desc).categoria;
        const metodo = /bizum/.test(pc) ? 'bizum' : /transf/.test(pc) ? 'transferencia' : 'tarjeta';
        insG.run(nuevoId('exp-bank'), userId, importe, fecha, CATEGORIAS.includes(cat) ? cat : 'otros', desc, metodo, tipo, ts, cb.account_id, hash);
        res.nuevos++;
      }
    }
  })();

  // Saldo real que da el banco: la cuenta de GastosPro se pone al día con él
  try {
    const b = await eb<{ balances?: { balance_type?: string; balance_amount?: { amount: string } }[] }>(`/accounts/${encodeURIComponent(cb.uid)}/balances`, { psu });
    const orden = ['CLBD', 'ITBD', 'CLAV', 'ITAV', 'XPCD', 'OPBD', 'PRCD', 'FWAV'];
    const lista = (b.balances || []).filter((x) => isFinite(Number(x.balance_amount?.amount)));
    lista.sort((x, y) => (orden.indexOf(x.balance_type || '') + 99) % 99 - (orden.indexOf(y.balance_type || '') + 99) % 99);
    if (lista.length && cb.account_id) {
      db.prepare('UPDATE accounts SET balance_ref = ?, balance_date = ? WHERE id = ? AND user_id = ?').run(r2(Number(lista[0].balance_amount!.amount)), hoy(), cb.account_id, userId);
    }
  } catch (e) {
    console.error('[Bancos] saldo', (e as Error).message);
  }
  db.prepare('UPDATE bank_accounts SET last_sync = ? WHERE uid = ?').run(Date.now(), cb.uid);
  return res;
}

const enCurso = new Set<string>();
export async function sincronizarEnlace(linkId: string, psu?: Psu): Promise<Resultado> {
  const link = db.prepare('SELECT * FROM bank_links WHERE id = ?').get(linkId) as Enlace | undefined;
  if (!link) throw new ErrorBanco(404, 'NO_EXISTE', 'Conexión no encontrada.');
  if (link.status !== 'activo') throw new ErrorBanco(409, 'CADUCADO', 'El permiso de este banco ha caducado: vuelve a conectarlo.');
  if (enCurso.has(linkId)) throw new ErrorBanco(409, 'EN_CURSO', 'Ya se está sincronizando.');
  enCurso.add(linkId);
  const total: Resultado = { nuevos: 0, enlazados: 0, ingresos: 0, cuentas: 0 };
  try {
    if (link.valid_until && Date.parse(link.valid_until) < Date.now()) {
      db.prepare("UPDATE bank_links SET status = 'caducado' WHERE id = ?").run(linkId);
      throw new ErrorBanco(409, 'CADUCADO', 'El permiso de este banco ha caducado: vuelve a conectarlo.');
    }
    const cuentas = db.prepare('SELECT * FROM bank_accounts WHERE link_id = ?').all(linkId) as CuentaBanco[];
    for (const cb of cuentas) {
      const r = await sincronizarCuenta(link, cb, psu);
      total.nuevos += r.nuevos; total.enlazados += r.enlazados; total.ingresos += r.ingresos; total.cuentas++;
    }
    db.prepare('UPDATE bank_links SET last_sync = ?, last_error = NULL WHERE id = ?').run(Date.now(), linkId);
    return total;
  } catch (e: any) {
    const msg = e instanceof ErrorBanco ? e.message : 'Error inesperado al sincronizar.';
    // 401/403 del banco = permiso retirado o caducado
    const caduco = e instanceof ErrorBanco && (e.codigo === 'CADUCADO' || ((e.status === 401 || e.status === 403) && e.codigo !== 'NO_CONFIGURADO'));
    db.prepare(`UPDATE bank_links SET last_error = ?, last_sync = ?${caduco ? ", status = 'caducado'" : ''} WHERE id = ?`).run(msg.slice(0, 300), Date.now(), linkId);
    throw e;
  } finally {
    enCurso.delete(linkId);
  }
}

// Cada 15 minutos mira qué conexiones llevan más de 6 horas sin sincronizar
export function startBancosSchedule() {
  const tic = async () => {
    if (!configurado()) return;
    db.prepare("UPDATE bank_links SET status = 'caducado' WHERE status = 'activo' AND valid_until IS NOT NULL AND valid_until < ?").run(new Date().toISOString());
    const due = db.prepare("SELECT id FROM bank_links WHERE status = 'activo' AND (last_sync IS NULL OR last_sync < ?)").all(Date.now() - CADA) as { id: string }[];
    for (const d of due) {
      try {
        const r = await sincronizarEnlace(d.id);
        if (r.nuevos || r.ingresos || r.enlazados) console.log(`[Bancos] ${d.id}: ${r.nuevos} gastos, ${r.ingresos} ingresos, ${r.enlazados} enlazados`);
      } catch (e) {
        console.error('[Bancos] sincronización', d.id, (e as Error).message);
      }
    }
  };
  setTimeout(() => void tic(), 60_000).unref();
  setInterval(() => void tic(), 15 * 60 * 1000).unref();
}

// ------------------------------------------------------------------ Rutas con sesión (/api/finanzas/bancos…)
export const bancosRouter = Router();
bancosRouter.use(authMiddleware);

const enlaceJson = (l: Enlace & { last_error: string | null; created_at: number }) => {
  const cuentas = db.prepare(`SELECT b.uid, b.name, b.iban_tail, b.currency, b.account_id, a.name AS cuenta, b.last_sync FROM bank_accounts b
                                LEFT JOIN accounts a ON a.id = b.account_id WHERE b.link_id = ?`).all(l.id) as any[];
  const dias = l.valid_until ? Math.ceil((Date.parse(l.valid_until) - Date.now()) / 86400000) : null;
  return { id: l.id, banco: l.aspsp_name, pais: l.aspsp_country, estado: l.status, caduca: l.valid_until, diasRestantes: dias,
    ultimaSync: l.last_sync, error: l.last_error, cuentas: cuentas.map((c) => ({ uid: c.uid, nombre: c.name, iban: c.iban_tail, moneda: c.currency, cuentaId: c.account_id, cuenta: c.cuenta })) };
};

bancosRouter.get('/', (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user!.userId;
  const enlaces = db.prepare("SELECT * FROM bank_links WHERE user_id = ? AND status != 'sustituido' ORDER BY created_at").all(userId) as any[];
  res.json({ configurado: configurado(), redirect: REDIRECT, enlaces: enlaces.map(enlaceJson) });
});

bancosRouter.get('/lista', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    res.json({ bancos: await listaBancos() });
  } catch (e: any) {
    res.status(e.status && e.status < 600 ? e.status : 502).json({ error: e.message });
  }
});

bancosRouter.post('/conectar', async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user!.userId;
  try {
    const nombre = String(req.body?.banco || '');
    const banco = (await listaBancos()).find((a) => a.name === nombre);
    if (!banco) { res.status(400).json({ error: 'Elige un banco de la lista.' }); return; }
    const psuType = req.body?.tipo === 'business' && (banco.psu_types || []).includes('business') ? 'business' : 'personal';
    const valid = new Date(Date.now() + diasPermiso(banco) * 86400000 - 3600000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const state = crypto.randomBytes(24).toString('hex');
    db.prepare('DELETE FROM bank_states WHERE created_at < ?').run(Date.now() - 3600000);
    db.prepare('INSERT INTO bank_states (state, user_id, aspsp_name, aspsp_country, psu_type, valid_until, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(state, userId, banco.name, banco.country, psuType, valid, Date.now());
    const r = await eb<{ url: string }>('/auth', { metodo: 'POST', psu: psuDe(req), cuerpo: {
      access: { valid_until: valid }, aspsp: { name: banco.name, country: banco.country }, state, redirect_url: REDIRECT, psu_type: psuType, language: 'es' } });
    res.json({ url: r.url });
  } catch (e: any) {
    res.status(e.status && e.status < 600 ? e.status : 502).json({ error: e.message });
  }
});

bancosRouter.post('/:id/sincronizar', async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user!.userId;
  const l = db.prepare('SELECT id FROM bank_links WHERE id = ? AND user_id = ?').get(req.params.id, userId);
  if (!l) { res.status(404).json({ error: 'Conexión no encontrada.' }); return; }
  try {
    res.json(await sincronizarEnlace(String(req.params.id), psuDe(req)));
  } catch (e: any) {
    res.status(e.status && e.status < 600 ? e.status : 502).json({ error: e.message });
  }
});

// Desconectar: se cierra el permiso en el banco. Los movimientos ya traídos se quedan.
bancosRouter.delete('/:id', async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user!.userId;
  const l = db.prepare('SELECT * FROM bank_links WHERE id = ? AND user_id = ?').get(req.params.id, userId) as Enlace | undefined;
  if (!l) { res.status(404).json({ error: 'Conexión no encontrada.' }); return; }
  try { await eb(`/sessions/${encodeURIComponent(l.session_id)}`, { metodo: 'DELETE', psu: psuDe(req) }); } catch (e) { console.error('[Bancos] cerrar sesión', (e as Error).message); }
  db.transaction(() => {
    db.prepare('DELETE FROM bank_accounts WHERE link_id = ?').run(l.id);
    db.prepare('DELETE FROM bank_links WHERE id = ?').run(l.id);
  })();
  res.json({ ok: true });
});

// ------------------------------------------------------------------ Vuelta desde el banco (sin sesión: la protege el «state»)
export const bancosVueltaRouter = Router();
bancosVueltaRouter.get('/vuelta', async (req: Request, res: Response) => {
  const volver = (ok: boolean, msg: string) => res.redirect(302, `/?banco=${ok ? 'ok' : 'error'}&msg=${encodeURIComponent(msg.slice(0, 200))}#cuentas`);
  const state = String(req.query.state || '');
  const st = /^[0-9a-f]{48}$/.test(state)
    ? (db.prepare('SELECT * FROM bank_states WHERE state = ?').get(state) as { user_id: string; aspsp_name: string; aspsp_country: string; psu_type: string; valid_until: string; created_at: number } | undefined)
    : undefined;
  if (st) db.prepare('DELETE FROM bank_states WHERE state = ?').run(state); // cada state vale una sola vez
  if (!st || Date.now() - st.created_at > 3600000) { volver(false, 'El enlace ha caducado o no es válido. Vuelve a pulsar «Conectar banco».'); return; }
  if (req.query.error) { volver(false, req.query.error === 'access_denied' ? 'Has cancelado el permiso en el banco.' : String(req.query.error_description || req.query.error)); return; }
  const code = String(req.query.code || '');
  if (!code) { volver(false, 'El banco no ha devuelto el permiso.'); return; }
  try {
    const s = await eb<{ session_id: string; access?: { valid_until?: string }; accounts?: any[] }>('/sessions', { metodo: 'POST', cuerpo: { code }, psu: psuDe(req) });
    const linkId = nuevoId('bank');
    const ahora = Date.now();
    let nuevas = 0;
    db.transaction(() => {
      // Con los bancos de Redsys, un permiso nuevo anula el anterior del mismo banco
      db.prepare("UPDATE bank_links SET status = 'sustituido' WHERE user_id = ? AND aspsp_name = ? AND aspsp_country = ? AND status != 'sustituido'").run(st.user_id, st.aspsp_name, st.aspsp_country);
      db.prepare('INSERT INTO bank_links (id, user_id, session_id, aspsp_name, aspsp_country, psu_type, valid_until, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(linkId, st.user_id, s.session_id, st.aspsp_name, st.aspsp_country, st.psu_type, s.access?.valid_until || st.valid_until, 'activo', ahora);
      for (const a of s.accounts || []) {
        if (!a?.uid) continue;
        const iban = String(a.account_id?.iban || a.all_account_ids?.[0]?.identification || '');
        const ident = String(a.identification_hash || iban || a.uid);
        const tail = iban ? iban.replace(/\s/g, '').slice(-4) : '';
        // Si esta cuenta ya estaba conectada antes, se reutiliza su cuenta de GastosPro (renovar el permiso no duplica nada)
        const previa = db.prepare('SELECT account_id FROM bank_accounts WHERE user_id = ? AND ident = ? AND account_id IS NOT NULL ORDER BY created_at DESC LIMIT 1').get(st.user_id, ident) as { account_id: string } | undefined;
        let cuenta = previa?.account_id && db.prepare('SELECT id FROM accounts WHERE id = ? AND user_id = ?').get(previa.account_id, st.user_id) ? previa.account_id : null;
        if (!cuenta) {
          cuenta = nuevoId('acc');
          const nombre = `${String(a.name || a.product || 'Cuenta').slice(0, 40)}${tail ? ` ·${tail}` : ''}`;
          db.prepare('INSERT INTO accounts (id, user_id, name, kind, bank, color, archived, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)')
            .run(cuenta, st.user_id, nombre, a.cash_account_type === 'CARD' ? 'tarjeta' : a.cash_account_type === 'SVGS' ? 'ahorro' : 'banco', st.aspsp_name.slice(0, 60), '#2563eb', ahora);
          nuevas++;
        }
        db.prepare('DELETE FROM bank_accounts WHERE uid = ?').run(a.uid);
        db.prepare('INSERT INTO bank_accounts (uid, link_id, user_id, account_id, ident, iban_tail, name, currency, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(a.uid, linkId, st.user_id, cuenta, ident, tail, String(a.name || a.product || ''), String(a.currency || 'EUR'), ahora);
      }
      db.prepare("DELETE FROM bank_accounts WHERE link_id IN (SELECT id FROM bank_links WHERE user_id = ? AND status = 'sustituido')").run(st.user_id);
      db.prepare("DELETE FROM bank_links WHERE user_id = ? AND status = 'sustituido'").run(st.user_id);
    })();
    // Primera sincronización ya, con el usuario delante (trae hasta 90 días)
    const psu = psuDe(req);
    void sincronizarEnlace(linkId, psu).catch((e) => console.error('[Bancos] primera sincronización', (e as Error).message));
    volver(true, `${st.aspsp_name} conectado${nuevas ? `: ${nuevas} cuenta(s) nueva(s)` : ''}. Trayendo movimientos…`);
  } catch (e: any) {
    console.error('[Bancos] sesión', e?.message);
    volver(false, e?.message || 'No se pudo completar la conexión.');
  }
});

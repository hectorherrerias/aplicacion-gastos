import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db';

// Internal API for other apps on the mini PC: monthly totals (Mi Cartera, savings rate) and adding expenses (bot, Jarvis Control).
// Enabled only when INTERNAL_TOKEN is set; callers send it in the "X-Internal-Token" header.
// INTERNAL_USER picks whose expenses are summed (default: hector).
export const internalRouter = Router();

function tokenOk(req: Request): boolean {
  const expected = process.env.INTERNAL_TOKEN || '';
  const given = String(req.header('x-internal-token') || '');
  if (expected.length < 24 || given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

internalRouter.get('/monthly', (req: Request, res: Response) => {
  if (!tokenOk(req)) {
    res.status(401).json({ error: 'No autorizado.' });
    return;
  }
  const username = process.env.INTERNAL_USER || 'hector';
  const user = db.prepare('SELECT id FROM users WHERE username = ?').get(username) as { id: string } | undefined;
  if (!user) {
    res.status(404).json({ error: 'Usuario no encontrado.' });
    return;
  }
  const months = db
    .prepare(
      `SELECT substr(date, 1, 7) AS month,
              ROUND(SUM(CASE WHEN type = 'refund' THEN 0 ELSE amount END), 2) AS expenses,
              ROUND(SUM(CASE WHEN type = 'refund' THEN amount ELSE 0 END), 2) AS refunds,
              COUNT(*) AS count
         FROM expenses WHERE user_id = ?
        GROUP BY month ORDER BY month`
    )
    .all(user.id) as { month: string; expenses: number; refunds: number; count: number }[];
  const cats = db
    .prepare(
      `SELECT substr(date, 1, 7) AS month, category_id AS category,
              ROUND(SUM(CASE WHEN type = 'refund' THEN -amount ELSE amount END), 2) AS total
         FROM expenses WHERE user_id = ?
        GROUP BY month, category_id`
    )
    .all(user.id) as { month: string; category: string; total: number }[];
  const budget = db
    .prepare("SELECT value FROM user_settings WHERE user_id = ? AND key = 'budget_monthly'")
    .get(user.id) as { value: string } | undefined;
  res.json({
    months: months.map((m) => ({
      ...m,
      net: Math.round((m.expenses - m.refunds) * 100) / 100,
      by_category: Object.fromEntries(cats.filter((c) => c.month === m.month).map((c) => [c.category, c.total])),
    })),
    budget_monthly: budget ? Number(budget.value) || null : null,
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Apuntar gastos desde el bot de Telegram y Jarvis Control («12 € café», «gasolina 50 euros»).
// Si no llega categoría, se deduce de los gastos anteriores con palabras parecidas y, si no hay, por palabras clave.
// Solo se pueden borrar (deshacer) los apuntados por esta vía en las últimas 24 horas.

import { CATEGORIAS, deducirCategoria, plano, palabras } from '../categorias';
export { CATEGORIAS, deducirCategoria, plano, palabras };
const METODOS = ['tarjeta', 'efectivo', 'bizum', 'transferencia', 'otro'];

function usuario(req: Request, res: Response): string | null {
  if (!tokenOk(req)) {
    res.status(401).json({ error: 'No autorizado.' });
    return null;
  }
  const user = db.prepare('SELECT id FROM users WHERE username = ?').get(process.env.INTERNAL_USER || 'hector') as { id: string } | undefined;
  if (!user) {
    res.status(404).json({ error: 'Usuario no encontrado.' });
    return null;
  }
  return user.id;
}

internalRouter.post('/expenses', (req: Request, res: Response) => {
  const userId = usuario(req, res);
  if (!userId) return;
  const b = req.body || {};
  const amount = Math.round(Number(b.amount) * 100) / 100;
  const description = String(b.description || '').trim().slice(0, 200);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || '')) ? String(b.date) : new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
  if (!(amount > 0) || amount > 100000) {
    res.status(400).json({ error: 'Importe no válido.' });
    return;
  }
  if (!description) {
    res.status(400).json({ error: 'Falta la descripción.' });
    return;
  }
  const type = b.type === 'refund' ? 'refund' : 'expense';
  const elegida = CATEGORIAS.includes(b.category_id) ? { categoria: b.category_id, como: '' } : type === 'refund' ? { categoria: 'otros', como: '' } : deducirCategoria(userId, description);
  const method = METODOS.includes(b.payment_method) ? b.payment_method : 'tarjeta';
  const id = `exp-bot-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
  const createdAt = Date.now();
  db.prepare(`
    INSERT INTO expenses (id, user_id, amount, date, category_id, description, payment_method, type, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, userId, amount, date, elegida.categoria, description, method, type, createdAt);
  res.status(201).json({ id, amount, date, category_id: elegida.categoria, como: elegida.como, description, payment_method: method, type, created_at: createdAt });
});

internalRouter.delete('/expenses/:id', (req: Request, res: Response) => {
  const userId = usuario(req, res);
  if (!userId) return;
  const row = db.prepare('SELECT id, created_at FROM expenses WHERE id = ? AND user_id = ?').get(req.params.id, userId) as { id: string; created_at: number } | undefined;
  if (!row || !row.id.startsWith('exp-bot-') || Date.now() - row.created_at > 24 * 3600 * 1000) {
    res.status(404).json({ error: 'Solo se pueden deshacer los gastos apuntados por el bot en las últimas 24 horas.' });
    return;
  }
  db.prepare('DELETE FROM expenses WHERE id = ?').run(row.id);
  res.status(204).end();
});

// Totales entre dos fechas (resumen semanal del briefing de los domingos)
internalRouter.get('/summary', (req: Request, res: Response) => {
  const userId = usuario(req, res);
  if (!userId) return;
  const fecha = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
  const desde = fecha(req.query.from);
  const hasta = fecha(req.query.to);
  if (!desde || !hasta) {
    res.status(400).json({ error: 'Fechas no válidas (from y to, AAAA-MM-DD).' });
    return;
  }
  const filas = db
    .prepare(
      `SELECT category_id AS category, type, ROUND(SUM(amount), 2) AS total, COUNT(*) AS n
         FROM expenses WHERE user_id = ? AND date >= ? AND date <= ?
        GROUP BY category_id, type`
    )
    .all(userId, desde, hasta) as { category: string; type: string; total: number; n: number }[];
  const porCategoria: Record<string, number> = {};
  let gastos = 0;
  let devoluciones = 0;
  let movimientos = 0;
  for (const f of filas) {
    const signo = f.type === 'refund' ? -1 : 1;
    porCategoria[f.category] = Math.round(((porCategoria[f.category] || 0) + signo * f.total) * 100) / 100;
    if (f.type === 'refund') devoluciones += f.total; else gastos += f.total;
    movimientos += f.n;
  }
  res.json({ from: desde, to: hasta, expenses: Math.round(gastos * 100) / 100, refunds: Math.round(devoluciones * 100) / 100,
    net: Math.round((gastos - devoluciones) * 100) / 100, count: movimientos, by_category: porCategoria });
});

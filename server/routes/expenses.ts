import { Router, Response } from 'express';
import { db } from '../db';
import { authMiddleware, AuthenticatedRequest } from '../auth';
import { runSafetyBackup } from '../backup';
import { aprenderCategoria } from '../categorias';

export const expensesRouter = Router();

// Protect all expense routes with JWT middleware
expensesRouter.use(authMiddleware);

interface ExpenseRow {
  id: string;
  user_id: string;
  amount: number;
  date: string;
  category_id: string;
  description: string;
  payment_method: string;
  type?: string;
  created_at: number;
  account_id?: string | null;
  import_hash?: string | null;
}

// La cuenta tiene que ser del mismo usuario; si no, se guarda sin cuenta
const accountFor = (userId: string, id: unknown): string | null => {
  if (!id || typeof id !== 'string') return null;
  const r = db.prepare('SELECT id FROM accounts WHERE id = ? AND user_id = ?').get(id, userId) as { id: string } | undefined;
  return r ? r.id : null;
};

const MAX_DESCRIPTION = 500;

// Dates are stored as ISO 'YYYY-MM-DD' strings
const isValidDate = (value: unknown): boolean => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const mapRowToExpense =(row: ExpenseRow) => ({
  id: row.id,
  amount: Number(row.amount),
  date: row.date,
  categoryId: row.category_id,
  description: row.description,
  paymentMethod: row.payment_method,
  type: (row.type === 'refund' ? 'refund' : 'expense') as 'expense' | 'refund',
  createdAt: row.created_at,
  accountId: row.account_id || null,
  importHash: row.import_hash || null,
});

// GET /api/expenses - List only the logged-in user's expenses & refunds
expensesRouter.get('/', (req: AuthenticatedRequest, res: Response): void => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      res.status(401).json({ error: 'No autorizado' });
      return;
    }

    const rows = db
      .prepare('SELECT * FROM expenses WHERE user_id = ? ORDER BY date DESC, created_at DESC')
      .all(userId) as ExpenseRow[];

    const expenses = rows.map(mapRowToExpense);
    res.json({ expenses });
  } catch (error) {
    console.error('[Expenses API Error]', error);
    res.status(500).json({ error: 'Error al consultar movimientos en SQLite.' });
  }
});

// POST /api/expenses - Create new expense or refund for the logged-in user
expensesRouter.post('/', (req: AuthenticatedRequest, res: Response): void => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      res.status(401).json({ error: 'No autorizado' });
      return;
    }

    const { amount, date, categoryId, description, paymentMethod, type, accountId } = req.body;

    const parsedAmount = Math.round(Number(amount) * 100) / 100;
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      res.status(400).json({ error: 'El importe debe ser un número positivo.' });
      return;
    }

    if (!date || !categoryId || !description) {
      res.status(400).json({ error: 'Faltan campos obligatorios (fecha, categoría o descripción).' });
      return;
    }

    if (!isValidDate(date)) {
      res.status(400).json({ error: 'La fecha no es válida (formato esperado AAAA-MM-DD).' });
      return;
    }

    if (typeof description !== 'string' || description.length > MAX_DESCRIPTION) {
      res.status(400).json({ error: `La descripción no puede superar ${MAX_DESCRIPTION} caracteres.` });
      return;
    }

    const id = `exp-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
    const createdAt = Date.now();
    const method = paymentMethod || 'tarjeta';
    const movementType = type === 'refund' ? 'refund' : 'expense';
    const account = accountFor(userId, accountId);

    db.prepare(`
      INSERT INTO expenses (id, user_id, amount, date, category_id, description, payment_method, type, created_at, account_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, userId, parsedAmount, date, categoryId, description.trim(), method, movementType, createdAt, account);

    const createdExpense = {
      id,
      amount: parsedAmount,
      date,
      categoryId,
      description: description.trim(),
      paymentMethod: method,
      type: movementType as 'expense' | 'refund',
      createdAt,
      accountId: account,
      importHash: null,
    };

    res.status(201).json({ expense: createdExpense });
  } catch (error) {
    console.error('[Expenses API Error]', error);
    res.status(500).json({ error: 'Error al guardar el movimiento en SQLite.' });
  }
});

// PUT /api/expenses/:id - Update existing expense or refund of the logged-in user
expensesRouter.put('/:id', (req: AuthenticatedRequest, res: Response): void => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      res.status(401).json({ error: 'No autorizado' });
      return;
    }

    const { id } = req.params;
    const { amount, date, categoryId, description, paymentMethod, type, accountId } = req.body;

    const existing = db
      .prepare('SELECT * FROM expenses WHERE id = ? AND user_id = ?')
      .get(id, userId) as ExpenseRow | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Movimiento no encontrado o no pertenece a tu cuenta.' });
      return;
    }

    const parsedAmount = amount !== undefined ? Math.round(Number(amount) * 100) / 100 : existing.amount;
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      res.status(400).json({ error: 'El importe debe ser un número positivo.' });
      return;
    }

    if (date && !isValidDate(date)) {
      res.status(400).json({ error: 'La fecha no es válida (formato esperado AAAA-MM-DD).' });
      return;
    }

    if (description !== undefined && (typeof description !== 'string' || description.length > MAX_DESCRIPTION)) {
      res.status(400).json({ error: `La descripción no puede superar ${MAX_DESCRIPTION} caracteres.` });
      return;
    }

    const newDate = date || existing.date;
    const newCategory = categoryId || existing.category_id;
    const newDesc = description !== undefined ? description.trim() : existing.description;
    const newMethod = paymentMethod || existing.payment_method;
    const newType = type !== undefined ? (type === 'refund' ? 'refund' : 'expense') : (existing.type || 'expense');
    const newAccount = accountId !== undefined ? accountFor(userId, accountId) : existing.account_id || null;

    db.prepare(`
      UPDATE expenses
      SET amount = ?, date = ?, category_id = ?, description = ?, payment_method = ?, type = ?, account_id = ?
      WHERE id = ? AND user_id = ?
    `).run(parsedAmount, newDate, newCategory, newDesc, newMethod, newType, newAccount, id, userId);
    // Si cambias la categoría, se recuerda para ese comercio la próxima vez
    if (newType === 'expense' && newCategory !== existing.category_id) aprenderCategoria(userId, newDesc, newCategory);

    const updated = {
      id,
      amount: parsedAmount,
      date: newDate,
      categoryId: newCategory,
      description: newDesc,
      paymentMethod: newMethod,
      type: newType as 'expense' | 'refund',
      createdAt: existing.created_at,
      accountId: newAccount,
      importHash: existing.import_hash || null,
    };

    res.json({ expense: updated });
  } catch (error) {
    console.error('[Expenses API Error]', error);
    res.status(500).json({ error: 'Error al actualizar el movimiento en SQLite.' });
  }
});

// DELETE /api/expenses/:id - Delete an expense or refund belonging to the logged-in user
expensesRouter.delete('/:id', (req: AuthenticatedRequest, res: Response): void => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      res.status(401).json({ error: 'No autorizado' });
      return;
    }

    const { id } = req.params;
    const existing = db
      .prepare('SELECT * FROM expenses WHERE id = ? AND user_id = ?')
      .get(id, userId) as ExpenseRow | undefined;
    
    if (!existing) {
      res.status(404).json({ error: 'Movimiento no encontrado o no pertenece a tu cuenta.' });
      return;
    }

    db.prepare('DELETE FROM expenses WHERE id = ? AND user_id = ?').run(id, userId);

    res.json({
      message: 'Movimiento eliminado correctamente de SQLite.',
      deletedExpense: mapRowToExpense(existing),
    });
  } catch (error) {
    console.error('[Expenses API Error]', error);
    res.status(500).json({ error: 'Error al eliminar el movimiento en SQLite.' });
  }
});

// POST /api/expenses/clear - Clear all expenses of the logged-in user
// Requires { confirm: "BORRAR" } and always snapshots the database first
expensesRouter.post('/clear', async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      res.status(401).json({ error: 'No autorizado' });
      return;
    }
    if (req.body?.confirm !== 'BORRAR') {
      res.status(400).json({ error: 'Para vaciar todo hay que confirmar escribiendo BORRAR.' });
      return;
    }

    await runSafetyBackup('vaciar');
    db.prepare('DELETE FROM expenses WHERE user_id = ?').run(userId);
    res.json({ message: 'Todos tus movimientos han sido eliminados (se guardó una copia antes).' });
  } catch (error) {
    console.error('[Expenses API Error]', error);
    res.status(500).json({ error: 'Error al vaciar la tabla de movimientos.' });
  }
});

// POST /api/expenses/import - Bulk import (merge) for the logged-in user; snapshots the database first
expensesRouter.post('/import', async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      res.status(401).json({ error: 'No autorizado' });
      return;
    }

    const { expenses } = req.body;
    if (!Array.isArray(expenses)) {
      res.status(400).json({ error: 'El formato de datos debe ser un array de gastos o reembolsos.' });
      return;
    }

    await runSafetyBackup('importar');
    const insertStmt = db.prepare(`
      INSERT OR REPLACE INTO expenses (id, user_id, amount, date, category_id, description, payment_method, type, created_at, account_id, import_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // Only overwrite rows that belong to this user: an imported id that already
    // exists for another account gets a fresh id instead of replacing that row
    const ownerStmt = db.prepare('SELECT user_id FROM expenses WHERE id = ?');

    const insertMany = db.transaction((items: any[]) => {
      let imported = 0;
      for (const exp of items) {
        if (!exp || typeof exp !== 'object') continue;
        let id = exp.id || `exp-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
        const owner = ownerStmt.get(id) as { user_id: string } | undefined;
        if (owner && owner.user_id !== userId) {
          id = `exp-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
        }
        const amount = Number(exp.amount) || 0;
        const date = exp.date;
        const categoryId = exp.categoryId || exp.category_id || 'otros';
        const description = String(exp.description || '').trim().slice(0, MAX_DESCRIPTION);
        const paymentMethod = exp.paymentMethod || exp.payment_method || 'tarjeta';
        const type = exp.type === 'refund' ? 'refund' : 'expense';
        const createdAt = exp.createdAt || exp.created_at || Date.now();

        if (amount > 0 && isValidDate(date) && description) {
          const prev = db.prepare('SELECT account_id, import_hash FROM expenses WHERE id = ? AND user_id = ?').get(id, userId) as { account_id: string | null; import_hash: string | null } | undefined;
          const account = exp.accountId !== undefined ? accountFor(userId, exp.accountId) : prev?.account_id || null;
          const hash = typeof exp.importHash === 'string' && /^[0-9a-f]{24}$/.test(exp.importHash) ? exp.importHash : prev?.import_hash || null;
          insertStmt.run(id, userId, amount, date, categoryId, description, paymentMethod, type, createdAt, account, hash);
          imported++;
        }
      }
      return imported;
    });

    const imported = insertMany(expenses);
    const skipped = expenses.length - imported;

    res.json({
      message: `${imported} movimientos importados en tu cuenta${skipped > 0 ? ` (${skipped} omitidos por datos no válidos)` : ''}.`,
      imported,
      skipped,
    });
  } catch (error) {
    console.error('[Expenses API Error]', error);
    res.status(500).json({ error: 'Error al importar movimientos.' });
  }
});

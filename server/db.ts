import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import bcrypt from 'bcryptjs';

// Resolve SQLite file path
const dataDir = process.env.DATA_DIR || path.join(process.cwd(), 'data');

if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = process.env.DATABASE_FILE || path.join(dataDir, 'database.sqlite');
console.log(`[Database] Initializing SQLite database at: ${dbPath}`);

export const db = new Database(dbPath);

// Enable WAL mode for better concurrency and performance
db.pragma('journal_mode = WAL');

// Initialize database schema and tables automatically
export const initDatabase = () => {
  // 1. Users table
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT,
      created_at INTEGER NOT NULL
    );
  `);

  // 2. Expenses table (with user_id for multi-user data isolation and type for expenses/refunds)
  db.exec(`
    CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      amount REAL NOT NULL,
      date TEXT NOT NULL,
      category_id TEXT NOT NULL,
      description TEXT NOT NULL,
      payment_method TEXT DEFAULT 'tarjeta',
      type TEXT DEFAULT 'expense',
      created_at INTEGER NOT NULL
    );
  `);

  // Auto-migration: check if user_id and type columns exist in existing expenses table
  try {
    const tableInfo = db.prepare("PRAGMA table_info('expenses')").all() as Array<{ name: string }>;
    const hasUserId = tableInfo.some((col) => col.name === 'user_id');
    if (!hasUserId) {
      console.log('[Database] Migrating expenses table: adding user_id column...');
      db.exec("ALTER TABLE expenses ADD COLUMN user_id TEXT DEFAULT 'usr-admin-default';");
    }

    const hasType = tableInfo.some((col) => col.name === 'type');
    if (!hasType) {
      console.log('[Database] Migrating expenses table: adding type column for refunds support...');
      db.exec("ALTER TABLE expenses ADD COLUMN type TEXT DEFAULT 'expense';");
    }
  } catch (err) {
    console.error('[Database Migration Error]', err);
  }

  // Create indexes for fast multi-user querying
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_expenses_user ON expenses(user_id);
    CREATE INDEX IF NOT EXISTS idx_expenses_user_date ON expenses(user_id, date);
    CREATE INDEX IF NOT EXISTS idx_expenses_user_cat ON expenses(user_id, category_id);
    CREATE INDEX IF NOT EXISTS idx_expenses_user_type ON expenses(user_id, type);
  `);

  // 3. User Settings table (User-specific budget, currency, etc.)
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (user_id, key)
    );
  `);

  // 4. Recurring monthly expenses (alquiler, suscripciones...). last_month = last 'YYYY-MM' already generated
  db.exec(`
    CREATE TABLE IF NOT EXISTS recurring (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      amount REAL NOT NULL,
      category_id TEXT NOT NULL,
      description TEXT NOT NULL,
      payment_method TEXT DEFAULT 'tarjeta',
      day_of_month INTEGER NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      last_month TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_recurring_user ON recurring(user_id);
  `);

  // 5. Punto central de finanzas: cuentas, ingresos y movimientos importados de extractos del banco.
  //    Solo se AÑADEN tablas y columnas: nada de lo que ya existía cambia, y el bot y Mi Cartera siguen igual
  //    (ellos solo leen la tabla expenses, y los ingresos van en su propia tabla).
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'banco',
      bank TEXT DEFAULT '',
      color TEXT DEFAULT '#059669',
      balance_ref REAL,
      balance_date TEXT,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_accounts_user ON accounts(user_id);

    CREATE TABLE IF NOT EXISTS incomes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      amount REAL NOT NULL,
      date TEXT NOT NULL,
      category_id TEXT NOT NULL DEFAULT 'otros',
      description TEXT NOT NULL,
      account_id TEXT,
      import_hash TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_incomes_user_date ON incomes(user_id, date);
    CREATE INDEX IF NOT EXISTS idx_incomes_hash ON incomes(import_hash);

    -- Dinero que pasa entre tus propias cuentas (p. ej. Santander → Revolut): no es gasto ni ingreso,
    -- pero cuenta para el saldo de cada cuenta y sirve para reconocer la otra mitad al importar.
    -- "origen" guarda el apunte que se reclasificó (si lo hubo), por si hay que recuperarlo.
    CREATE TABLE IF NOT EXISTS traspasos (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      account_id TEXT,
      sentido TEXT NOT NULL CHECK (sentido IN ('sale', 'entra')),
      amount REAL NOT NULL,
      date TEXT NOT NULL,
      description TEXT NOT NULL,
      import_hash TEXT,
      origen TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_traspasos_user_date ON traspasos(user_id, date);
    CREATE INDEX IF NOT EXISTS idx_traspasos_hash ON traspasos(user_id, import_hash);
    CREATE TABLE IF NOT EXISTS categoria_aprendida (
      user_id TEXT NOT NULL,
      clave TEXT NOT NULL,
      categoria TEXT NOT NULL,
      veces INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, clave)
    );
  `);
  try {
    const cols = (db.prepare("PRAGMA table_info('expenses')").all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes('account_id')) db.exec('ALTER TABLE expenses ADD COLUMN account_id TEXT;');
    if (!cols.includes('import_hash')) db.exec('ALTER TABLE expenses ADD COLUMN import_hash TEXT;');
    db.exec('CREATE INDEX IF NOT EXISTS idx_expenses_hash ON expenses(import_hash);');
  } catch (err) {
    console.error('[Database Migration Error]', err);
  }

  // 6. Bancos conectados por open banking (Enable Banking). Solo lectura de saldos y movimientos.
  db.exec(`
    CREATE TABLE IF NOT EXISTS bank_links (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      aspsp_name TEXT NOT NULL,
      aspsp_country TEXT NOT NULL,
      psu_type TEXT NOT NULL DEFAULT 'personal',
      valid_until TEXT,
      status TEXT NOT NULL DEFAULT 'activo',
      last_sync INTEGER,
      last_error TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bank_links_user ON bank_links(user_id);
    CREATE TABLE IF NOT EXISTS bank_accounts (
      uid TEXT PRIMARY KEY,
      link_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      account_id TEXT,
      ident TEXT,
      iban_tail TEXT,
      name TEXT,
      currency TEXT,
      last_sync INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bank_accounts_link ON bank_accounts(link_id);
    CREATE TABLE IF NOT EXISTS bank_states (
      state TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      aspsp_name TEXT NOT NULL,
      aspsp_country TEXT NOT NULL,
      psu_type TEXT NOT NULL,
      valid_until TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);

  // Seed default administrator if users table is empty
  const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
  if (userCount.count === 0) {
    const adminUser = process.env.ADMIN_USER || 'admin';
    const adminPassword = process.env.ADMIN_PASSWORD || 'admin123';
    const salt = bcrypt.genSaltSync(10);
    const passwordHash = bcrypt.hashSync(adminPassword, salt);
    const adminId = 'usr-admin-default';

    db.prepare(`
      INSERT INTO users (id, username, password_hash, name, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      adminId,
      adminUser,
      passwordHash,
      'Administrador',
      Date.now()
    );

    // Seed default settings for admin
    db.prepare('INSERT OR REPLACE INTO user_settings (user_id, key, value) VALUES (?, ?, ?)').run(adminId, 'budget_monthly', '2000');
    db.prepare('INSERT OR REPLACE INTO user_settings (user_id, key, value) VALUES (?, ?, ?)').run(adminId, 'currency', 'EUR');

    console.log(`[Database] Seeded initial administrator account: "${adminUser}"`);
  }

  console.log('[Database] SQLite multi-user schema verified and ready.');
};

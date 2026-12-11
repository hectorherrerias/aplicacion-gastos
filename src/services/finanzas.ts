// Cliente de /api/finanzas: cuentas, ingresos, resumen, importar extractos y preguntar a la IA local
export type TipoCuenta = 'banco' | 'ahorro' | 'tarjeta' | 'efectivo' | 'inversion' | 'otra';
export interface Cuenta {
  id: string;
  name: string;
  kind: TipoCuenta;
  bank: string;
  color: string;
  balanceRef: number | null;
  balanceDate: string | null;
  archived: boolean;
  balance: number | null;
  movimientos: number;
}
export type IngresoCat = 'nomina' | 'extra' | 'bizum' | 'intereses' | 'otros';
export interface Ingreso {
  id: string;
  amount: number;
  date: string;
  categoryId: IngresoCat;
  description: string;
  accountId: string | null;
  imported: boolean;
  createdAt: number;
}
export interface MesResumen { month: string; ingresos: number; gastos: number; ahorro: number }
export interface Resumen {
  meses: MesResumen[];
  porCategoria: { month: string; categoryId: string; total: number }[];
  ingresosPorCategoria: { month: string; categoryId: string; total: number }[];
  cuentas: Cuenta[];
  saldoTotal: number | null;
  ultimos: { id: string; date: string; amount: number; description: string; categoryId: string; accountId: string | null; kind: 'expense' | 'refund' | 'income' }[];
}
export type TipoMov = 'expense' | 'refund' | 'income';
export interface FilaImport {
  n: number;
  fecha: string;
  concepto: string;
  importe: number;
  tipo: TipoMov;
  categoria: string;
  hash: string;
  estado: 'nuevo' | 'ya_importado' | 'posible_manual';
  nota: string;
}

export interface EnlaceBanco {
  id: string;
  banco: string;
  pais: string;
  estado: 'activo' | 'caducado' | string;
  caduca: string | null;
  diasRestantes: number | null;
  ultimaSync: number | null;
  error: string | null;
  cuentas: { uid: string; nombre: string; iban: string; moneda: string; cuentaId: string | null; cuenta: string | null }[];
}
export interface BancoDisponible { name: string; country: string; logo?: string; psu_types?: string[]; beta?: boolean }

export const INGRESO_CATS: { id: IngresoCat; name: string; emoji: string }[] = [
  { id: 'nomina', name: 'Nómina', emoji: '💼' },
  { id: 'extra', name: 'Extra', emoji: '✨' },
  { id: 'bizum', name: 'Bizum recibido', emoji: '📱' },
  { id: 'intereses', name: 'Intereses', emoji: '📈' },
  { id: 'otros', name: 'Otros', emoji: '📦' },
];
export const TIPOS_CUENTA: { id: TipoCuenta; name: string; emoji: string }[] = [
  { id: 'banco', name: 'Cuenta corriente', emoji: '🏦' },
  { id: 'ahorro', name: 'Ahorro', emoji: '🐷' },
  { id: 'tarjeta', name: 'Tarjeta', emoji: '💳' },
  { id: 'efectivo', name: 'Efectivo', emoji: '💵' },
  { id: 'inversion', name: 'Inversión', emoji: '📊' },
  { id: 'otra', name: 'Otra', emoji: '📁' },
];

const headers = (): HeadersInit => {
  const t = localStorage.getItem('gastospro_jwt_token');
  return { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) };
};
async function pedir<T>(ruta: string, metodo = 'GET', cuerpo?: unknown): Promise<T> {
  const res = await fetch(`/api/finanzas${ruta}`, { method: metodo, headers: headers(), body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let data: any = {};
  try { data = await res.json(); } catch { /* sin cuerpo */ }
  if (!res.ok) throw new Error(data.error || 'No se pudo completar la operación.');
  return data as T;
}

export const finanzasApi = {
  cuentas: async () => (await pedir<{ cuentas: Cuenta[] }>('/cuentas')).cuentas,
  crearCuenta: async (c: Partial<Cuenta>) => (await pedir<{ cuenta: Cuenta }>('/cuentas', 'POST', c)).cuenta,
  editarCuenta: async (id: string, c: Partial<Cuenta>) => (await pedir<{ cuenta: Cuenta }>(`/cuentas/${id}`, 'PUT', c)).cuenta,
  borrarCuenta: async (id: string) => pedir(`/cuentas/${id}`, 'DELETE'),
  ingresos: async () => (await pedir<{ ingresos: Ingreso[] }>('/ingresos')).ingresos,
  crearIngreso: async (i: Partial<Ingreso>) => (await pedir<{ ingreso: Ingreso }>('/ingresos', 'POST', i)).ingreso,
  editarIngreso: async (id: string, i: Partial<Ingreso>) => (await pedir<{ ingreso: Ingreso }>(`/ingresos/${id}`, 'PUT', i)).ingreso,
  borrarIngreso: async (id: string) => pedir(`/ingresos/${id}`, 'DELETE'),
  resumen: async (meses = 12) => pedir<Resumen>(`/resumen?meses=${meses}`),
  previsualizar: async (accountId: string, texto: string) => pedir<{ filas: FilaImport[]; ignoradas: number }>('/importar/previsualizar', 'POST', { accountId, texto }),
  confirmar: async (accountId: string, filas: FilaImport[]) => pedir<{ gastos: number; ingresos: number; saltados: number }>('/importar/confirmar', 'POST', { accountId, filas }),
  bancos: async () => pedir<{ configurado: boolean; redirect: string; enlaces: EnlaceBanco[] }>('/bancos'),
  listaBancos: async () => (await pedir<{ bancos: BancoDisponible[] }>('/bancos/lista')).bancos,
  conectarBanco: async (banco: string, tipo: 'personal' | 'business') => (await pedir<{ url: string }>('/bancos/conectar', 'POST', { banco, tipo })).url,
  sincronizarBanco: async (id: string) => pedir<{ nuevos: number; enlazados: number; ingresos: number; cuentas: number }>(`/bancos/${id}/sincronizar`, 'POST', {}),
  desconectarBanco: async (id: string) => pedir(`/bancos/${id}`, 'DELETE'),
  preguntar: async (pregunta: string) => (await pedir<{ respuesta: string }>('/preguntar', 'POST', { pregunta })).respuesta,
};

// Los bancos españoles suelen dar el CSV en Windows-1252: si no es UTF-8 válido, se lee así
export async function leerTexto(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

const MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export const nombreMes = (m: string, corto = false) => {
  const n = MES[Number(m.slice(5, 7)) - 1] || m;
  return corto ? n.slice(0, 3) : `${n} ${m.slice(0, 4)}`;
};
export const euros = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : `${n.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
export const hoyISO = () => new Date().toLocaleDateString('sv-SE');

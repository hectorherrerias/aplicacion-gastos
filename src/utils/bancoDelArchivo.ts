// Adivina de qué banco es un extracto (por su formato, el nombre del archivo o las líneas de título)
// y lo cruza con tus cuentas, para subirlo siempre a la cuenta correcta.
import type { Cuenta } from '../services/finanzas';

const plano = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const BANCOS: { clave: string; nombre: string; re: RegExp }[] = [
  { clave: 'revolut', nombre: 'Revolut', re: /revolut/ },
  { clave: 'santander', nombre: 'Santander', re: /santander/ },
  { clave: 'bbva', nombre: 'BBVA', re: /bbva/ },
  { clave: 'caixabank', nombre: 'CaixaBank', re: /caixabank|la caixa|imagin/ },
  { clave: 'openbank', nombre: 'Openbank', re: /openbank/ },
  { clave: 'ing', nombre: 'ING', re: /(^|[^a-z])ing( direct)?([^a-z]|$)/ },
  { clave: 'sabadell', nombre: 'Sabadell', re: /sabadell/ },
  { clave: 'bankinter', nombre: 'Bankinter', re: /bankinter/ },
  { clave: 'unicaja', nombre: 'Unicaja', re: /unicaja/ },
  { clave: 'abanca', nombre: 'Abanca', re: /abanca/ },
  { clave: 'ibercaja', nombre: 'Ibercaja', re: /ibercaja/ },
  { clave: 'kutxabank', nombre: 'Kutxabank', re: /kutxa/ },
  { clave: 'n26', nombre: 'N26', re: /(^|[^a-z0-9])n26([^a-z0-9]|$)/ },
  { clave: 'myinvestor', nombre: 'MyInvestor', re: /myinvestor/ },
  { clave: 'wise', nombre: 'Wise', re: /(^|[^a-z])wise([^a-z]|$)/ },
];

/** Banco del archivo, o null si no se sabe. Solo mira el formato, el nombre del archivo y las
 *  líneas antes de la tabla: los conceptos («COMPRA REVOLUT**…») no cuentan, porque engañarían. */
export function bancoDelArchivo(nombreArchivo: string, textoCsv: string): { clave: string; nombre: string } | null {
  const lineas = textoCsv.split(/\r?\n/).slice(0, 30).map(plano);
  const cab = lineas.findIndex((l) => /fecha|date/.test(l) && /importe|amount|cargo|abono|cantidad/.test(l));
  const cabecera = cab >= 0 ? lineas[cab] : '';
  // Revolut: su exportación tiene columnas Producto/Estado (o Product/State)
  if (/producto|product/.test(cabecera) && /estado|state/.test(cabecera) && /(fecha de inicio|started date)/.test(cabecera)) return BANCOS[0];
  const titulo = `${plano(nombreArchivo)} ${(cab > 0 ? lineas.slice(0, cab) : []).join(' ')}`;
  if (/account-statement/.test(titulo)) return BANCOS[0];
  return BANCOS.find((b) => b.re.test(titulo)) || null;
}

/** Tu cuenta de ese banco (si hay una sola que lo nombre). */
export function cuentaDelBanco(cuentas: Cuenta[], clave: string): Cuenta | null {
  const b = BANCOS.find((x) => x.clave === clave);
  if (!b) return null;
  const encaja = cuentas.filter((c) => b.re.test(plano(`${c.name} ${c.bank || ''}`)));
  return encaja.length === 1 ? encaja[0] : null;
}

export const BANCOS_RAPIDOS = ['Santander', 'Revolut', 'BBVA', 'CaixaBank', 'ING', 'Openbank'];

// Archivo elegido desde otra pantalla (p. ej. «Subir Excel» en Cuentas) que Importar recoge al abrirse
let pendiente: { file: File; accountId: string } | null = null;
export const dejarArchivo = (file: File, accountId: string) => { pendiente = { file, accountId }; };
export const recogerArchivo = () => { const p = pendiente; pendiente = null; return p; };

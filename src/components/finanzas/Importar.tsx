import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Upload, FileText, Check } from 'lucide-react';
import { useToast } from '../ui/Toast';
import { CATEGORIES } from '../../constants/categories';
import { finanzasApi, leerTexto, euros, INGRESO_CATS, type Cuenta, type FilaImport, type TipoMov } from '../../services/finanzas';
import type { Vista } from './Navegacion';

type Fila = FilaImport & { incluir: boolean };

// Importar el extracto del banco: eliges cuenta y archivo, revisas lo que ha entendido y confirmas
export const Importar: React.FC<{ version: number; onCambio: () => void; irA: (v: Vista) => void }> = ({ version, onCambio, irA }) => {
  const { showToast } = useToast();
  const [cuentas, setCuentas] = useState<Cuenta[]>([]);
  const [accountId, setAccountId] = useState('');
  const [archivo, setArchivo] = useState('');
  const [filas, setFilas] = useState<Fila[] | null>(null);
  const [ignoradas, setIgnoradas] = useState(0);
  const [error, setError] = useState('');
  const [trabajando, setTrabajando] = useState(false);
  const [encima, setEncima] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    finanzasApi.cuentas().then((c) => {
      const activas = c.filter((x) => !x.archived);
      setCuentas(activas);
      setAccountId((prev) => prev || (activas.length === 1 ? activas[0].id : ''));
    }).catch(() => setCuentas([]));
  }, [version]);

  const leer = async (f: File) => {
    setError('');
    if (!accountId) { setError('Elige primero la cuenta del extracto.'); return; }
    if (/\.(xlsx?|ods|pdf)$/i.test(f.name)) {
      setError('Ese archivo no es CSV. Ábrelo en Excel o Numbers y usa «Guardar como… CSV», o descarga el extracto en CSV desde la web del banco.');
      return;
    }
    setTrabajando(true);
    setArchivo(f.name);
    try {
      const texto = await leerTexto(f);
      const r = await finanzasApi.previsualizar(accountId, texto);
      setFilas(r.filas.map((x) => ({ ...x, incluir: x.estado === 'nuevo' })));
      setIgnoradas(r.ignoradas);
      if (!r.filas.length) setError('No he encontrado movimientos en el archivo.');
    } catch (e: any) {
      setError(e.message);
      setFilas(null);
    } finally {
      setTrabajando(false);
    }
  };

  const cambiar = (i: number, c: Partial<Fila>) => setFilas((p) => (p ? p.map((f, k) => (k === i ? { ...f, ...c } : f)) : p));

  const cuenta = useMemo(() => {
    const sel = (filas || []).filter((f) => f.incluir);
    const g = sel.filter((f) => f.tipo !== 'income').reduce((a, f) => a + (f.tipo === 'refund' ? -f.importe : f.importe), 0);
    const i = sel.filter((f) => f.tipo === 'income').reduce((a, f) => a + f.importe, 0);
    return { n: sel.length, gastos: Math.round(g * 100) / 100, ingresos: Math.round(i * 100) / 100 };
  }, [filas]);

  const confirmar = async () => {
    if (!filas) return;
    const sel = filas.filter((f) => f.incluir);
    if (!sel.length) return;
    setTrabajando(true);
    try {
      const r = await finanzasApi.confirmar(accountId, sel);
      showToast({ title: 'Extracto importado', message: `${r.gastos} gastos y ${r.ingresos} ingresos añadidos${r.saltados ? ` (${r.saltados} ya estaban)` : ''}.`, type: 'success' });
      setFilas(null);
      setArchivo('');
      onCambio();
      irA('inicio');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setTrabajando(false);
    }
  };

  if (!cuentas.length) {
    return (
      <div className="fz-card fz-empty">
        <b>Primero crea la cuenta del banco</b>
        Cada extracto pertenece a una cuenta. Créala y vuelve aquí.
        <div style={{ marginTop: 14 }}><button className="btn-primary" onClick={() => irA('cuentas')}>Ir a Cuentas</button></div>
      </div>
    );
  }

  const nuevos = filas?.filter((f) => f.estado === 'nuevo').length || 0;
  const ya = filas?.filter((f) => f.estado === 'ya_importado').length || 0;
  const manual = filas?.filter((f) => f.estado === 'posible_manual').length || 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="fz-head">
        <div>
          <h2>Importar extracto del banco</h2>
          <p>Descarga los movimientos en CSV desde la web o app de tu banco y súbelos aquí. Nada se guarda hasta que confirmes.</p>
        </div>
      </div>

      <div className="fz-card">
        <div className="fz-form">
          <label className="fz-field"><span>¿De qué cuenta es el extracto?</span>
            <select className="fz-input" value={accountId} onChange={(e) => { setAccountId(e.target.value); setFilas(null); }}>
              <option value="">Elige una cuenta…</option>
              {cuentas.map((c) => <option key={c.id} value={c.id}>{c.name}{c.bank ? ` · ${c.bank}` : ''}</option>)}
            </select>
          </label>
          <div
            className={`fz-drop${encima ? ' on' : ''}`}
            onClick={() => input.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setEncima(true); }}
            onDragLeave={() => setEncima(false)}
            onDrop={(e) => { e.preventDefault(); setEncima(false); const f = e.dataTransfer.files[0]; if (f) leer(f); }}
          >
            <Upload size={26} style={{ marginBottom: 6 }} />
            <div style={{ fontWeight: 700 }}>{trabajando ? 'Leyendo…' : archivo ? `Archivo: ${archivo}` : 'Pulsa o arrastra aquí el CSV'}</div>
            <div style={{ fontSize: '0.82rem', marginTop: 4 }}>Vale cualquier CSV con columnas de fecha, concepto e importe (o cargo y abono).</div>
            <input ref={input} type="file" accept=".csv,.txt,text/csv" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) leer(f); }} />
          </div>
          {error && <div className="fz-error">{error}</div>}
        </div>
      </div>

      {filas && filas.length > 0 && (
        <div className="fz-card">
          <h3><span><FileText size={16} style={{ verticalAlign: -3 }} /> {filas.length} movimientos leídos</span></h3>
          <div className="fz-note">
            <b>{nuevos}</b> nuevos{ya ? <> · <b>{ya}</b> ya importados antes (no se repiten)</> : null}
            {manual ? <> · <b>{manual}</b> parecen ya apuntados a mano (desmarcados; márcalos si no lo son)</> : null}
            {ignoradas ? <> · {ignoradas} líneas sin fecha o importe ignoradas</> : null}. Revisa la categoría y desmarca lo que no quieras.
          </div>
          <div className="fz-table-wrap" style={{ maxHeight: '55vh' }}>
            <table className="fz-table">
              <thead>
                <tr><th></th><th>Fecha</th><th>Concepto</th><th style={{ textAlign: 'right' }}>Importe</th><th>Tipo</th><th>Categoría</th><th>Estado</th></tr>
              </thead>
              <tbody>
                {filas.map((f, i) => (
                  <tr key={f.hash} className={f.incluir ? '' : 'off'}>
                    <td><input type="checkbox" checked={f.incluir} disabled={f.estado === 'ya_importado'} onChange={(e) => cambiar(i, { incluir: e.target.checked })} aria-label="Incluir" /></td>
                    <td style={{ whiteSpace: 'nowrap' }}>{f.fecha.split('-').reverse().join('/')}</td>
                    <td style={{ minWidth: 180 }}>{f.concepto}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} className={f.tipo === 'expense' ? 'fz-neg' : 'fz-pos'}>{f.tipo === 'expense' ? '−' : '+'}{euros(f.importe)}</td>
                    <td>
                      <select value={f.tipo} onChange={(e) => {
                        const tipo = e.target.value as TipoMov;
                        cambiar(i, { tipo, categoria: tipo === 'income' ? 'otros' : f.tipo === 'income' ? 'otros' : f.categoria });
                      }}>
                        <option value="expense">Gasto</option>
                        <option value="refund">Devolución</option>
                        <option value="income">Ingreso</option>
                      </select>
                    </td>
                    <td>
                      <select value={f.categoria} onChange={(e) => cambiar(i, { categoria: e.target.value })}>
                        {(f.tipo === 'income' ? INGRESO_CATS.map((c) => ({ id: c.id, name: c.name })) : CATEGORIES.map((c) => ({ id: c.id, name: c.name }))).map((c) => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {f.estado === 'nuevo' && <span className="fz-tag nuevo">Nuevo</span>}
                      {f.estado === 'ya_importado' && <span className="fz-tag ya">Ya estaba</span>}
                      {f.estado === 'posible_manual' && <span className="fz-tag manual" title={f.nota}>¿Repetido?</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="fz-sticky">
            <div className="fz-sub" style={{ margin: 0 }}>
              Se añadirán <b>{cuenta.n}</b>: gastos {euros(cuenta.gastos)} · ingresos {euros(cuenta.ingresos)}
            </div>
            <div className="fz-actions">
              <button className="btn-secondary" onClick={() => { setFilas(null); setArchivo(''); }}>Cancelar</button>
              <button className="btn-primary" disabled={!cuenta.n || trabajando} onClick={confirmar}><Check size={16} /> Importar {cuenta.n}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

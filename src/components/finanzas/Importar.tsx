import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Upload, FileText, Check, FileSpreadsheet } from 'lucide-react';
import { useToast } from '../ui/Toast';
import { CATEGORIES } from '../../constants/categories';
import { archivoATextoCsv } from '../../utils/hojaCalculo';
import { finanzasApi, euros, INGRESO_CATS, type Cuenta, type FilaImport, type TipoMov } from '../../services/finanzas';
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
  const [nueva, setNueva] = useState<string | null>(null);

  // Crear la cuenta aquí mismo, sin salir de esta pantalla
  const crear = async () => {
    const name = (nueva || '').trim();
    if (!name) return;
    try {
      const c = await finanzasApi.crearCuenta({ name, kind: 'banco' });
      setCuentas((p) => [...p, c]);
      setAccountId(c.id);
      setNueva(null);
      setError('');
      onCambio();
    } catch (e: any) {
      setError(e.message);
    }
  };
  const formNueva = (
    <div className="fz-nueva">
      <input className="fz-input" autoFocus placeholder="p. ej. Santander nómina" value={nueva || ''} maxLength={60}
        onChange={(e) => setNueva(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void crear(); }} />
      <button className="btn-primary" disabled={!(nueva || '').trim()} onClick={() => void crear()}>Crear</button>
      {cuentas.length > 0 && <button className="btn-secondary" onClick={() => setNueva(null)}>Cancelar</button>}
    </div>
  );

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
    if (/\.(ods|pdf|numbers)$/i.test(f.name)) {
      setError('Ese formato no vale. Descarga los movimientos en Excel (.xlsx o .xls) o en CSV desde la web de tu banco.');
      return;
    }
    setTrabajando(true);
    setArchivo(f.name);
    try {
      const texto = await archivoATextoCsv(f);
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

  // Lo que ya tenías apuntado (con el bot o a mano) y no marcas se enlaza: queda en su cuenta y no vuelve a salir
  const enlaces = (filas || []).filter((f) => !f.incluir && f.estado === 'posible_manual' && f.manualId).map((f) => ({ hash: f.hash, manualId: f.manualId!, tipo: f.tipo }));
  // Traspasos entre tus cuentas que dejas sin marcar: se guardan aparte (no son gasto ni ingreso)
  const traspasosSel = (filas || []).filter((f) => !f.incluir && f.estado === 'traspaso');

  const confirmar = async () => {
    if (!filas) return;
    const sel = filas.filter((f) => f.incluir);
    if (!sel.length && !enlaces.length && !traspasosSel.length) return;
    setTrabajando(true);
    try {
      const r = await finanzasApi.confirmar(accountId, sel, enlaces, traspasosSel);
      const partes = [`${r.gastos} gastos y ${r.ingresos} ingresos añadidos`];
      if (r.enlazados) partes.push(`${r.enlazados} que ya tenías apuntados, enlazados a la cuenta`);
      if (r.traspasos) partes.push(`${r.traspasos} traspasos entre tus cuentas apartados${r.reclasificados ? ` (${r.reclasificados} apunte(s) que contaban doble, corregidos)` : ''}`);
      showToast({ title: 'Extracto importado', message: `${partes.join(' · ')}.`, type: 'success' });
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
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="fz-head"><div><h2>Subir el Excel del banco</h2><p>Así entran tus movimientos sin apuntarlos uno a uno.</p></div></div>
        <div className="fz-card">
          <div className="fz-form">
            <div className="fz-field"><span>Primero, ponle nombre a tu cuenta del banco</span></div>
            <div className="fz-sub" style={{ marginTop: -6 }}>Solo se hace una vez. Si tienes varias cuentas, crea una por cada una.</div>
            {formNueva}
            {error && <div className="fz-error">{error}</div>}
          </div>
        </div>
      </div>
    );
  }

  const nuevos = filas?.filter((f) => f.estado === 'nuevo').length || 0;
  const ya = filas?.filter((f) => f.estado === 'ya_importado').length || 0;
  const manual = filas?.filter((f) => f.estado === 'posible_manual').length || 0;
  const traspasos = filas?.filter((f) => f.estado === 'traspaso').length || 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="fz-head">
        <div>
          <h2>Subir el Excel del banco</h2>
          <p>Así entran tus movimientos sin apuntarlos uno a uno. Nada se guarda hasta que lo confirmes.</p>
        </div>
      </div>

      {!filas && (
        <ol className="fz-pasos">
          <li><b>Descarga los movimientos</b> en la web o app de tu banco: busca «Movimientos» → «Descargar» o «Exportar» y elige <b>Excel</b>.</li>
          <li><b>Elige la cuenta</b> y <b>sube el archivo</b> aquí abajo.</li>
          <li><b>Revisa</b> lo que he entendido y pulsa <b>Importar</b>. Lo que ya subiste antes no se repite.</li>
        </ol>
      )}

      <div className="fz-card">
        <div className="fz-form">
          <label className="fz-field"><span>1. ¿De qué cuenta es?</span>
            <select className="fz-input" value={accountId} onChange={(e) => {
              if (e.target.value === '__nueva') { setNueva(''); return; }
              setAccountId(e.target.value); setFilas(null);
            }}>
              <option value="">Elige una cuenta…</option>
              {cuentas.map((c) => <option key={c.id} value={c.id}>{c.name}{c.bank ? ` · ${c.bank}` : ''}</option>)}
              <option value="__nueva">＋ Otra cuenta nueva…</option>
            </select>
          </label>
          {nueva !== null && formNueva}
          <div
            className={`fz-drop${encima ? ' on' : ''}`}
            onClick={() => input.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setEncima(true); }}
            onDragLeave={() => setEncima(false)}
            onDrop={(e) => { e.preventDefault(); setEncima(false); const f = e.dataTransfer.files[0]; if (f) leer(f); }}
          >
            {archivo ? <FileSpreadsheet size={30} style={{ marginBottom: 6 }} /> : <Upload size={30} style={{ marginBottom: 6 }} />}
            <div style={{ fontWeight: 700, fontSize: '1.02rem' }}>{trabajando ? 'Leyendo…' : archivo ? archivo : '2. Pulsa aquí para elegir el archivo'}</div>
            <div style={{ fontSize: '0.82rem', marginTop: 4 }}>{archivo ? 'Pulsa para cambiarlo' : 'Excel (.xlsx, .xls) o CSV · en el ordenador también puedes arrastrarlo'}</div>
            <input ref={input} type="file" accept=".xlsx,.xls,.csv,.txt,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) leer(f); }} />
          </div>
          {error && <div className="fz-error">{error}</div>}
        </div>
      </div>

      {filas && filas.length > 0 && (
        <div className="fz-card">
          <h3><span><FileText size={16} style={{ verticalAlign: -3 }} /> 3. Revisa los {filas.length} movimientos</span></h3>
          <div className="fz-note">
            {nuevos === 0 && ya > 0 && !manual && !traspasos ? <><b>Ya lo tenías todo:</b> no hay movimientos nuevos en este archivo. </> : null}
            <b>{nuevos}</b> nuevos{ya ? <> · <b>{ya}</b> ya importados antes (no se repiten)</> : null}
            {manual ? <> · <b>{manual}</b> ya los tenías apuntados (se enlazan, no se repiten)</> : null}
            {traspasos ? <> · <b>{traspasos}</b> traspasos entre tus cuentas (no cuentan como gasto)</> : null}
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
                    <td style={{ minWidth: 180 }}>{f.concepto}{(f.estado === 'posible_manual' || f.estado === 'traspaso') && f.nota ? <div className="fz-muted" style={{ fontSize: '0.76rem', marginTop: 2 }}>{f.nota}</div> : null}</td>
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
                      {f.estado === 'posible_manual' && <span className="fz-tag manual" title={f.nota}>Ya apuntado</span>}
                      {f.estado === 'traspaso' && <span className="fz-tag ya" title={f.nota}>Traspaso</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="fz-sticky">
            <div className="fz-sub" style={{ margin: 0 }}>
              Se añadirán <b>{cuenta.n}</b>: gastos {euros(cuenta.gastos)} · ingresos {euros(cuenta.ingresos)}{enlaces.length ? <> · se enlazan <b>{enlaces.length}</b></> : null}
            </div>
            <div className="fz-actions">
              <button className="btn-secondary" onClick={() => { setFilas(null); setArchivo(''); }}>Cancelar</button>
              <button className="btn-primary" disabled={(!cuenta.n && !enlaces.length && !traspasosSel.length) || trabajando} onClick={confirmar}><Check size={16} /> {cuenta.n ? `Importar ${cuenta.n}` : 'Guardar'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

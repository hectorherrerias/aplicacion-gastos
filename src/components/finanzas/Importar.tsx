import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Upload, FileText, Check, FileSpreadsheet } from 'lucide-react';
import { useToast } from '../ui/Toast';
import { CATEGORIES } from '../../constants/categories';
import { archivoATextoCsv } from '../../utils/hojaCalculo';
import { finanzasApi, euros, INGRESO_CATS, TIPOS_CUENTA, type Cuenta, type FilaImport, type TipoMov } from '../../services/finanzas';
import { bancoDelArchivo, cuentaDelBanco, recogerArchivo, BANCOS_RAPIDOS } from '../../utils/bancoDelArchivo';
import type { Vista } from './Navegacion';

type Fila = FilaImport & { incluir: boolean };

// Subir el Excel del banco: una tarjeta por cuenta con su botón. Si el archivo es de otro banco
// (p. ej. pulsas Santander y subes el de Revolut), se pone solo en la cuenta correcta.
export const Importar: React.FC<{ version: number; onCambio: () => void; irA: (v: Vista) => void }> = ({ version, onCambio, irA }) => {
  const { showToast } = useToast();
  const [cuentas, setCuentas] = useState<Cuenta[]>([]);
  const [cargado, setCargado] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [archivo, setArchivo] = useState('');
  const [texto, setTexto] = useState('');
  const [filas, setFilas] = useState<Fila[] | null>(null);
  const [ignoradas, setIgnoradas] = useState(0);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [sugerencia, setSugerencia] = useState<{ nombre: string; elegida: string } | null>(null);
  const [trabajando, setTrabajando] = useState<string | null>(null);
  const [encima, setEncima] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const destino = useRef('');
  const [nueva, setNueva] = useState('');

  const cargar = () => finanzasApi.cuentas().then((c) => { const a = c.filter((x) => !x.archived); setCuentas(a); setCargado(true); return a; });
  useEffect(() => { cargar().catch(() => setCargado(true)); }, [version]);

  // Archivo elegido desde Cuentas → se procesa al llegar aquí
  useEffect(() => {
    if (!cargado) return;
    const p = recogerArchivo();
    if (p) void leer(p.file, p.accountId);
  }, [cargado]);

  const nombreCuenta = (id: string) => cuentas.find((c) => c.id === id)?.name || '';

  const previsualizar = async (id: string, txt: string) => {
    const r = await finanzasApi.previsualizar(id, txt);
    setAccountId(id);
    setFilas(r.filas.map((x) => ({ ...x, incluir: x.estado === 'nuevo' })));
    setIgnoradas(r.ignoradas);
    if (!r.filas.length) setError('No he encontrado movimientos en el archivo.');
  };

  const leer = async (f: File, elegida: string, lista = cuentas) => {
    setError(''); setAviso(''); setSugerencia(null); setFilas(null);
    if (/\.(ods|pdf|numbers)$/i.test(f.name)) {
      setError('Ese formato no vale. Descarga los movimientos en Excel (.xlsx o .xls) o en CSV desde la web de tu banco.');
      return;
    }
    setTrabajando(elegida);
    setArchivo(f.name);
    try {
      const txt = await archivoATextoCsv(f);
      setTexto(txt);
      let id = elegida;
      const banco = bancoDelArchivo(f.name, txt);
      if (banco) {
        const suya = cuentaDelBanco(lista, banco.clave);
        const elegidaEsDeEseBanco = lista.find((c) => c.id === elegida && cuentaDelBanco([c], banco.clave));
        if (suya && suya.id !== elegida) {
          id = suya.id;
          setAviso(`Este archivo es de ${banco.nombre}: lo he puesto en tu cuenta «${suya.name}».`);
        } else if (!suya && !elegidaEsDeEseBanco) {
          setSugerencia({ nombre: banco.nombre, elegida });
        }
      }
      if (!id) { setError('No sé de qué banco es este archivo: pulsa «Subir Excel» en la tarjeta de su cuenta.'); setFilas(null); return; }
      await previsualizar(id, txt);
    } catch (e: any) {
      setError(e.message);
      setFilas(null);
    } finally {
      setTrabajando(null);
    }
  };

  const elegirArchivo = (id: string) => { destino.current = id; input.current?.click(); };

  // Crear la cuenta aquí mismo (con los bancos más habituales a un toque)
  const crear = async (name: string) => {
    if (!name.trim()) return null;
    try {
      const c = await finanzasApi.crearCuenta({ name: name.trim(), kind: 'banco', bank: BANCOS_RAPIDOS.includes(name.trim()) ? name.trim() : '' });
      setNueva('');
      onCambio();
      await cargar();
      return c;
    } catch (e: any) {
      setError(e.message);
      return null;
    }
  };
  // «Parece de Revolut y no tienes esa cuenta»: la crea y vuelve a leer el archivo en ella
  const crearYSubir = async (nombre: string) => {
    const c = await crear(nombre);
    if (!c) return;
    setSugerencia(null);
    setAviso(`Cuenta «${c.name}» creada y el archivo puesto en ella.`);
    await previsualizar(c.id, texto);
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
    setTrabajando(accountId);
    try {
      const r = await finanzasApi.confirmar(accountId, sel, enlaces, traspasosSel);
      const partes = [`${r.gastos} gastos y ${r.ingresos} ingresos añadidos`];
      if (r.enlazados) partes.push(`${r.enlazados} que ya tenías apuntados, enlazados a la cuenta`);
      if (r.traspasos) partes.push(`${r.traspasos} traspasos entre tus cuentas apartados${r.reclasificados ? ` (${r.reclasificados} apunte(s) que contaban doble, corregidos)` : ''}`);
      showToast({ title: 'Extracto importado', message: `${partes.join(' · ')}.`, type: 'success' });
      setFilas(null);
      setArchivo('');
      setAviso('');
      setSugerencia(null);
      onCambio();
      irA('inicio');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setTrabajando(null);
    }
  };

  const formNueva = (
    <div className="fz-form">
      <div className="fz-chips">
        {BANCOS_RAPIDOS.filter((b) => !cuentas.some((c) => c.name.toLowerCase() === b.toLowerCase())).map((b) => (
          <button key={b} className="fz-chip" onClick={() => void crear(b)}>＋ {b}</button>
        ))}
      </div>
      <div className="fz-nueva">
        <input className="fz-input" placeholder="Otro nombre, p. ej. Tarjeta del Corte Inglés" value={nueva} maxLength={60}
          onChange={(e) => setNueva(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void crear(nueva); }} />
        <button className="btn-secondary" disabled={!nueva.trim()} onClick={() => void crear(nueva)}>Añadir</button>
      </div>
    </div>
  );

  if (!cargado) return <div className="fz-card fz-empty">Cargando…</div>;

  if (!cuentas.length) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="fz-head"><div><h2>Subir el Excel del banco</h2><p>Así entran tus movimientos sin apuntarlos uno a uno.</p></div></div>
        <div className="fz-card">
          <h3>¿Qué bancos tienes?</h3>
          <div className="fz-sub" style={{ marginBottom: 10 }}>Toca los tuyos. Solo se hace una vez; luego cada banco tendrá su botón para subir el Excel.</div>
          {formNueva}
          {error && <div className="fz-error">{error}</div>}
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
        <>
          <ol className="fz-pasos">
            <li>En la app o web de tu banco, <b>descarga los movimientos en Excel</b> (suele estar en «Movimientos» → «Descargar» o «Extracto»).</li>
            <li>Aquí, pulsa <b>Subir Excel</b> en la tarjeta de ese banco y elige el archivo.</li>
            <li><b>Revisa</b> y pulsa <b>Importar</b>. Lo que ya subiste no se repite.</li>
          </ol>

          <div className="fz-bancos">
            {cuentas.filter((c) => c.kind !== 'efectivo').map((c) => {
              const t = TIPOS_CUENTA.find((x) => x.id === c.kind);
              const ocupado = trabajando === c.id;
              return (
                <div key={c.id} className={`fz-banco${encima === c.id ? ' on' : ''}`} style={{ borderTopColor: c.color }}
                  onDragOver={(e) => { e.preventDefault(); setEncima(c.id); }}
                  onDragLeave={() => setEncima(null)}
                  onDrop={(e) => { e.preventDefault(); setEncima(null); const f = e.dataTransfer.files[0]; if (f) void leer(f, c.id); }}>
                  <div className="fz-banco-cab">
                    <div className="fz-dot" style={{ background: `${c.color}22`, color: c.color }}>{t?.emoji || '🏦'}</div>
                    <div className="fz-row-main">
                      <div className="fz-row-title">{c.name}</div>
                      <div className="fz-row-sub">
                        {c.subidoEl ? `Último Excel: ${new Date(c.subidoEl).toLocaleDateString('es-ES')}${c.hasta ? ` · movimientos hasta el ${c.hasta.split('-').reverse().join('/')}` : ''}` : 'Aún no has subido ninguno'}
                      </div>
                    </div>
                  </div>
                  <button className="btn-primary fz-banco-btn" disabled={!!trabajando} onClick={() => elegirArchivo(c.id)}>
                    {ocupado ? 'Leyendo…' : <><Upload size={16} /> Subir Excel de {c.name}</>}
                  </button>
                </div>
              );
            })}
            <div className="fz-banco fz-banco-nuevo">
              <div className="fz-row-title" style={{ marginBottom: 8 }}>¿Otro banco?</div>
              {formNueva}
            </div>
          </div>
          <input ref={input} type="file" accept=".xlsx,.xls,.csv,.txt,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void leer(f, destino.current); }} />
          {error && <div className="fz-error">{error}</div>}
        </>
      )}

      {filas && filas.length > 0 && (
        <div className="fz-card">
          <h3><span><FileText size={16} style={{ verticalAlign: -3 }} /> Revisa los {filas.length} movimientos</span></h3>
          <div className="fz-destino">
            <FileSpreadsheet size={16} /> <span className="fz-muted">{archivo}</span> → <b>{nombreCuenta(accountId)}</b>
            <select className="fz-input fz-input-sm" value={accountId} aria-label="Cambiar de cuenta" disabled={!!trabajando}
              onChange={(e) => { setAviso(''); setSugerencia(null); void previsualizar(e.target.value, texto).catch((er) => setError(er.message)); }}>
              {cuentas.map((c) => <option key={c.id} value={c.id}>{c.id === accountId ? 'Cambiar de cuenta…' : c.name}</option>)}
            </select>
          </div>
          {aviso && <div className="fz-ok">{aviso}</div>}
          {sugerencia && (
            <div className="fz-note fz-sugerencia">
              Parece un Excel de <b>{sugerencia.nombre}</b> y no tienes esa cuenta.
              <button className="btn-primary btn-sm" onClick={() => void crearYSubir(sugerencia.nombre)}>Crear «{sugerencia.nombre}» y subirlo ahí</button>
              <button className="btn-secondary btn-sm" onClick={() => setSugerencia(null)}>No, es de {nombreCuenta(accountId)}</button>
            </div>
          )}
          {error && <div className="fz-error">{error}</div>}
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
              <button className="btn-secondary" onClick={() => { setFilas(null); setArchivo(''); setAviso(''); setSugerencia(null); setError(''); }}>Cancelar</button>
              <button className="btn-primary" disabled={(!cuenta.n && !enlaces.length && !traspasosSel.length) || !!trabajando} onClick={confirmar}><Check size={16} /> {cuenta.n ? `Importar ${cuenta.n}` : 'Guardar'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

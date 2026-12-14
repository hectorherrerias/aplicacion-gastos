import React, { useEffect, useRef, useState } from 'react';
import { Plus, Pencil, Trash2, Upload } from 'lucide-react';
import { dejarArchivo } from '../../utils/bancoDelArchivo';
import type { Vista } from './Navegacion';
import { useToast } from '../ui/Toast';
import { Modal } from './Modal';
import { finanzasApi, euros, hoyISO, TIPOS_CUENTA, type Cuenta, type TipoCuenta } from '../../services/finanzas';

const COLORES = ['#059669', '#2563eb', '#7c3aed', '#d97706', '#e11d48', '#0891b2', '#475569'];

const CuentaModal: React.FC<{ cuenta?: Cuenta | null; onCerrar: () => void; onGuardado: () => void }> = ({ cuenta, onCerrar, onGuardado }) => {
  const { showToast } = useToast();
  const [name, setName] = useState(cuenta?.name || '');
  const [kind, setKind] = useState<TipoCuenta>(cuenta?.kind || 'banco');
  const [bank, setBank] = useState(cuenta?.bank || '');
  const [color, setColor] = useState(cuenta?.color || COLORES[0]);
  // Lo que se pide es el saldo de HOY: así el saldo se va actualizando con lo que apuntes o importes después
  const [saldo, setSaldo] = useState(cuenta?.balance !== null && cuenta?.balance !== undefined ? String(cuenta.balance).replace('.', ',') : '');
  const [error, setError] = useState('');

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setError('Ponle un nombre.'); return; }
    const txt = saldo.trim();
    let balanceRef: number | null | undefined = undefined;
    if (txt === '') balanceRef = cuenta && cuenta.balance !== null ? null : undefined;
    else {
      const n = Number(txt.replace(/\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
      if (!isFinite(n)) { setError('El saldo no es un número.'); return; }
      balanceRef = Math.round(n * 100) / 100;
    }
    const cambiaSaldo = balanceRef !== undefined && (!cuenta || balanceRef !== cuenta.balance);
    const datos: Partial<Cuenta> = { name: name.trim(), kind, bank: bank.trim(), color, ...(cambiaSaldo ? { balanceRef, balanceDate: hoyISO() } : {}) };
    try {
      if (cuenta) await finanzasApi.editarCuenta(cuenta.id, datos);
      else await finanzasApi.crearCuenta(datos);
      showToast({ title: cuenta ? 'Cuenta guardada' : 'Cuenta creada', message: name.trim(), type: 'success' });
      onGuardado();
      onCerrar();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <Modal titulo={cuenta ? 'Editar cuenta' : 'Nueva cuenta'} onCerrar={onCerrar}>
      <form className="fz-form" onSubmit={guardar}>
        {error && <div className="fz-error">{error}</div>}
        <label className="fz-field"><span>Nombre</span>
          <input className="fz-input" autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Cuenta nómina, Tarjeta, Efectivo…" />
        </label>
        <div className="fz-inline">
          <label className="fz-field"><span>Tipo</span>
            <select className="fz-input" value={kind} onChange={(e) => setKind(e.target.value as TipoCuenta)}>
              {TIPOS_CUENTA.map((t) => <option key={t.id} value={t.id}>{t.emoji} {t.name}</option>)}
            </select>
          </label>
          <label className="fz-field"><span>Banco (opcional)</span>
            <input className="fz-input" value={bank} maxLength={60} onChange={(e) => setBank(e.target.value)} placeholder="BBVA, MyInvestor…" />
          </label>
        </div>
        <label className="fz-field"><span>Saldo que tiene hoy (€)</span>
          <input className="fz-input" inputMode="decimal" value={saldo} onChange={(e) => setSaldo(e.target.value)} placeholder="Opcional, p. ej. 1.250,40" />
        </label>
        <div className="fz-note">A partir de este saldo, la app suma y resta sola lo que apuntes o importes en esta cuenta. Si un día no cuadra, vuelve a poner el saldo real.</div>
        <div className="fz-field"><span>Color</span>
          <div style={{ display: 'flex', gap: 8 }}>
            {COLORES.map((c) => (
              <button type="button" key={c} onClick={() => setColor(c)} aria-label={`Color ${c}`}
                style={{ width: 28, height: 28, borderRadius: 99, background: c, outline: color === c ? '3px solid var(--primary-200)' : 'none', outlineOffset: 2 }} />
            ))}
          </div>
        </div>
        <div className="fz-modal-actions">
          <button type="button" className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button type="submit" className="btn-primary">Guardar</button>
        </div>
      </form>
    </Modal>
  );
};

export const Cuentas: React.FC<{ version: number; onCambio: () => void; irA: (v: Vista) => void }> = ({ version, onCambio, irA }) => {
  const input = useRef<HTMLInputElement>(null);
  const destino = useRef('');
  const { showToast } = useToast();
  const [lista, setLista] = useState<Cuenta[]>([]);
  const [editando, setEditando] = useState<Cuenta | null | undefined>(undefined);
  const [cargando, setCargando] = useState(true);

  useEffect(() => {
    finanzasApi.cuentas().then(setLista).catch((e) => showToast({ title: 'Error', message: e.message, type: 'error' })).finally(() => setCargando(false));
  }, [version]);

  const borrar = async (c: Cuenta) => {
    if (!window.confirm(`¿Borrar la cuenta «${c.name}»?\n\nSus ${c.movimientos} movimientos NO se borran: se quedan en la app, solo que sin cuenta.`)) return;
    try {
      await finanzasApi.borrarCuenta(c.id);
      showToast({ title: 'Cuenta borrada', message: 'Los movimientos siguen en la app.', type: 'success' });
      onCambio();
    } catch (e: any) {
      showToast({ title: 'No se pudo borrar', message: e.message, type: 'error' });
    }
  };

  const total = lista.filter((c) => !c.archived && c.balance !== null).reduce((a, c) => a + (c.balance || 0), 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="fz-head">
        <div>
          <h2>Cuentas</h2>
          <p>Tus bancos, tarjetas y efectivo. Total: <b>{euros(Math.round(total * 100) / 100)}</b></p>
        </div>
        <button className="btn-primary" onClick={() => setEditando(null)}><Plus size={16} /> Nueva cuenta</button>
      </div>
      <div className="fz-card">
        {cargando ? (
          <div className="fz-empty">Cargando…</div>
        ) : lista.length === 0 ? (
          <div className="fz-empty"><b>Sin cuentas</b>Crea una por cada banco o tarjeta. Así sabrás cuánto tienes en cada sitio y podrás importar sus extractos.</div>
        ) : (
          <div className="fz-list">
            {lista.map((c) => {
              const t = TIPOS_CUENTA.find((x) => x.id === c.kind);
              return (
                <div className="fz-row fz-row-cuenta" key={c.id}>
                  <div className="fz-dot" style={{ background: `${c.color}22`, color: c.color }}>{t?.emoji || '🏦'}</div>
                  <div className="fz-row-main">
                    <div className="fz-row-title">{c.name}</div>
                    <div className="fz-row-sub">
                      {[c.bank, t?.name, `${c.movimientos} movimientos`, c.balanceDate ? `saldo puesto el ${c.balanceDate.split('-').reverse().join('/')}` : ''].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <div className="fz-amount">{c.balance === null ? <span className="fz-muted">sin saldo</span> : euros(c.balance)}</div>
                  <div className="fz-row-btns">
                    {c.kind !== 'efectivo' && (
                      <button className="btn-secondary btn-sm" onClick={() => { destino.current = c.id; input.current?.click(); }} title="Subir el Excel de esta cuenta">
                        <Upload size={14} /> Subir Excel
                      </button>
                    )}
                    <button className="fz-icon-btn" onClick={() => setEditando(c)} aria-label="Editar"><Pencil size={15} /></button>
                    <button className="fz-icon-btn" onClick={() => borrar(c)} aria-label="Borrar"><Trash2 size={15} /></button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <input ref={input} type="file" hidden accept=".xlsx,.xls,.csv,.txt,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { dejarArchivo(f, destino.current); irA('importar'); } }} />
      {editando !== undefined && <CuentaModal cuenta={editando} onCerrar={() => setEditando(undefined)} onGuardado={onCambio} />}
    </div>
  );
};

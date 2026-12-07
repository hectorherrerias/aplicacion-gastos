import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Pencil, Trash2 } from 'lucide-react';
import { useToast } from '../ui/Toast';
import { Modal } from './Modal';
import { finanzasApi, euros, nombreMes, hoyISO, INGRESO_CATS, type Cuenta, type Ingreso, type IngresoCat } from '../../services/finanzas';

// Alta / edición de un ingreso (nómina, bizum recibido, extra…)
export const IngresoModal: React.FC<{ ingreso?: Ingreso | null; onCerrar: () => void; onGuardado: () => void }> = ({ ingreso, onCerrar, onGuardado }) => {
  const { showToast } = useToast();
  const [cuentas, setCuentas] = useState<Cuenta[]>([]);
  const [amount, setAmount] = useState(ingreso ? String(ingreso.amount) : '');
  const [date, setDate] = useState(ingreso?.date || hoyISO());
  const [categoryId, setCategoryId] = useState<IngresoCat>(ingreso?.categoryId || 'nomina');
  const [description, setDescription] = useState(ingreso?.description || '');
  const [accountId, setAccountId] = useState(ingreso?.accountId || '');
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    finanzasApi.cuentas().then((c) => setCuentas(c.filter((x) => !x.archived))).catch(() => setCuentas([]));
  }, []);

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = parseFloat(amount.replace(/\./g, '').replace(',', '.'));
    const importe = amount.includes(',') ? n : parseFloat(amount);
    if (!(importe > 0)) { setError('Pon un importe mayor que 0.'); return; }
    const desc = description.trim() || INGRESO_CATS.find((c) => c.id === categoryId)?.name || 'Ingreso';
    setGuardando(true);
    try {
      const datos = { amount: importe, date, categoryId, description: desc, accountId: accountId || null };
      if (ingreso) await finanzasApi.editarIngreso(ingreso.id, datos);
      else await finanzasApi.crearIngreso(datos);
      showToast({ title: ingreso ? 'Ingreso actualizado' : 'Ingreso apuntado', message: `${desc}: ${euros(importe)}`, type: 'success' });
      onGuardado();
      onCerrar();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setGuardando(false);
    }
  };

  return (
    <Modal titulo={ingreso ? 'Editar ingreso' : 'Nuevo ingreso'} onCerrar={onCerrar}>
      <form className="fz-form" onSubmit={guardar}>
        {error && <div className="fz-error">{error}</div>}
        <div className="fz-inline">
          <label className="fz-field"><span>Importe (€)</span>
            <input className="fz-input" inputMode="decimal" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" required />
          </label>
          <label className="fz-field"><span>Fecha</span>
            <input className="fz-input" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
        </div>
        <label className="fz-field"><span>Tipo</span>
          <select className="fz-input" value={categoryId} onChange={(e) => setCategoryId(e.target.value as IngresoCat)}>
            {INGRESO_CATS.map((c) => <option key={c.id} value={c.id}>{c.emoji} {c.name}</option>)}
          </select>
        </label>
        <label className="fz-field"><span>Concepto</span>
          <input className="fz-input" value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} placeholder="Nómina de diciembre, Bizum de Ana…" />
        </label>
        {cuentas.length > 0 && (
          <label className="fz-field"><span>Cuenta donde entra</span>
            <select className="fz-input" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">Sin cuenta</option>
              {cuentas.map((c) => <option key={c.id} value={c.id}>{c.name}{c.bank ? ` · ${c.bank}` : ''}</option>)}
            </select>
          </label>
        )}
        <div className="fz-modal-actions">
          <button type="button" className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button type="submit" className="btn-primary" disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
};

export const Ingresos: React.FC<{ version: number; onCambio: () => void }> = ({ version, onCambio }) => {
  const { showToast } = useToast();
  const [lista, setLista] = useState<Ingreso[]>([]);
  const [cuentas, setCuentas] = useState<Cuenta[]>([]);
  const [editando, setEditando] = useState<Ingreso | null | undefined>(undefined);
  const [cargando, setCargando] = useState(true);

  const cargar = () => {
    Promise.all([finanzasApi.ingresos(), finanzasApi.cuentas()])
      .then(([i, c]) => { setLista(i); setCuentas(c); })
      .catch((e) => showToast({ title: 'Error', message: e.message, type: 'error' }))
      .finally(() => setCargando(false));
  };
  useEffect(cargar, [version]);

  const porMes = useMemo(() => {
    const m = new Map<string, Ingreso[]>();
    for (const i of lista) {
      const k = i.date.slice(0, 7);
      m.set(k, [...(m.get(k) || []), i]);
    }
    return [...m.entries()];
  }, [lista]);

  const borrar = async (i: Ingreso) => {
    if (!window.confirm(`¿Borrar «${i.description}» (${euros(i.amount)})?`)) return;
    try {
      await finanzasApi.borrarIngreso(i.id);
      showToast({ title: 'Ingreso borrado', type: 'success' });
      onCambio();
    } catch (e: any) {
      showToast({ title: 'No se pudo borrar', message: e.message, type: 'error' });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="fz-head">
        <div>
          <h2>Ingresos</h2>
          <p>Nómina, bizums que te hacen, extras… Con ellos el inicio calcula cuánto ahorras cada mes.</p>
        </div>
        <button className="btn-primary" onClick={() => setEditando(null)}><Plus size={16} /> Nuevo ingreso</button>
      </div>

      {cargando ? (
        <div className="fz-card fz-empty">Cargando…</div>
      ) : lista.length === 0 ? (
        <div className="fz-card fz-empty"><b>Aún no hay ingresos</b>Apunta tu nómina o importa el extracto del banco y aparecerán aquí.</div>
      ) : (
        porMes.map(([mes, items]) => (
          <div className="fz-card" key={mes}>
            <h3>
              <span style={{ textTransform: 'capitalize' }}>{nombreMes(mes)}</span>
              <span className="fz-amount fz-pos">{euros(Math.round(items.reduce((a, i) => a + i.amount, 0) * 100) / 100)}</span>
            </h3>
            <div className="fz-list">
              {items.map((i) => {
                const c = INGRESO_CATS.find((x) => x.id === i.categoryId);
                const cuenta = cuentas.find((x) => x.id === i.accountId);
                return (
                  <div className="fz-row" key={i.id}>
                    <div className="fz-dot" style={{ background: 'var(--success-bg)' }}>{c?.emoji || '💶'}</div>
                    <div className="fz-row-main">
                      <div className="fz-row-title">{i.description}</div>
                      <div className="fz-row-sub">{i.date.split('-').reverse().join('/')} · {c?.name}{cuenta ? ` · ${cuenta.name}` : ''}{i.imported ? ' · del extracto' : ''}</div>
                    </div>
                    <div className="fz-amount fz-pos">+{euros(i.amount)}</div>
                    <div className="fz-row-btns">
                      <button className="fz-icon-btn" onClick={() => setEditando(i)} aria-label="Editar"><Pencil size={15} /></button>
                      <button className="fz-icon-btn" onClick={() => borrar(i)} aria-label="Borrar"><Trash2 size={15} /></button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))
      )}

      {editando !== undefined && <IngresoModal ingreso={editando} onCerrar={() => setEditando(undefined)} onGuardado={onCambio} />}
    </div>
  );
};

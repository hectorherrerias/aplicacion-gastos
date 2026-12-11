import React, { useEffect, useMemo, useState } from 'react';
import { Link2, RefreshCw, Unlink, ShieldCheck, AlertTriangle } from 'lucide-react';
import { useToast } from '../ui/Toast';
import { Modal } from './Modal';
import { finanzasApi, type BancoDisponible, type EnlaceBanco } from '../../services/finanzas';

const haceCuanto = (t: number | null) => {
  if (!t) return 'nunca';
  const min = Math.round((Date.now() - t) / 60000);
  if (min < 2) return 'ahora mismo';
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `hace ${h} h` : `hace ${Math.round(h / 24)} días`;
};

// Elegir banco y saltar a su web para dar el permiso (solo lectura)
const ConectarModal: React.FC<{ onCerrar: () => void; preseleccion?: string }> = ({ onCerrar, preseleccion }) => {
  const [lista, setLista] = useState<BancoDisponible[] | null>(null);
  const [error, setError] = useState('');
  const [buscar, setBuscar] = useState(preseleccion || '');
  const [elegido, setElegido] = useState(preseleccion || '');
  const [tipo, setTipo] = useState<'personal' | 'business'>('personal');
  const [yendo, setYendo] = useState(false);

  useEffect(() => {
    finanzasApi.listaBancos().then(setLista).catch((e) => setError(e.message));
  }, []);
  const filtrados = useMemo(() => {
    const q = buscar.trim().toLowerCase();
    return (lista || []).filter((b) => !q || b.name.toLowerCase().includes(q)).slice(0, 60);
  }, [lista, buscar]);
  const banco = (lista || []).find((b) => b.name === elegido);

  const ir = async () => {
    if (!elegido) return;
    setYendo(true);
    setError('');
    try {
      window.location.href = await finanzasApi.conectarBanco(elegido, tipo);
    } catch (e: any) {
      setError(e.message);
      setYendo(false);
    }
  };

  return (
    <Modal titulo="Conectar un banco" onCerrar={onCerrar}>
      <div className="fz-form">
        <div className="fz-note">
          <ShieldCheck size={15} style={{ verticalAlign: -3 }} /> Solo lectura: la app podrá ver saldos y movimientos, <b>nunca mover dinero</b>. Te llevaremos a la web de tu banco para que des el permiso con tu clave de siempre; tu contraseña no pasa por aquí.
        </div>
        {error && <div className="fz-error">{error}</div>}
        <label className="fz-field"><span>Busca tu banco</span>
          <input className="fz-input" autoFocus value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="BBVA, CaixaBank, ING…" />
        </label>
        <div style={{ maxHeight: 240, overflow: 'auto', border: '1px solid var(--border-color)', borderRadius: 10 }}>
          {lista === null && !error && <div className="fz-empty">Cargando bancos…</div>}
          {lista && filtrados.length === 0 && <div className="fz-empty">No aparece. Prueba con otro nombre.</div>}
          {filtrados.map((b) => (
            <button key={b.name} type="button" onClick={() => setElegido(b.name)} className="fz-row"
              style={{ width: '100%', padding: '8px 10px', background: elegido === b.name ? 'var(--primary-50)' : undefined, textAlign: 'left' }}>
              {b.logo ? <img src={b.logo} alt="" width={28} height={28} style={{ borderRadius: 6, objectFit: 'contain', background: '#fff' }} /> : <span className="fz-dot">🏦</span>}
              <span className="fz-row-title" style={{ flex: 1 }}>{b.name}{b.beta ? ' (beta)' : ''}</span>
            </button>
          ))}
        </div>
        {banco && (banco.psu_types || []).includes('business') && (banco.psu_types || []).includes('personal') && (
          <label className="fz-field"><span>Tipo de cuenta</span>
            <select className="fz-input" value={tipo} onChange={(e) => setTipo(e.target.value as 'personal' | 'business')}>
              <option value="personal">Particular</option>
              <option value="business">Empresa / autónomo</option>
            </select>
          </label>
        )}
        <div className="fz-modal-actions">
          <button type="button" className="btn-secondary" onClick={onCerrar}>Cancelar</button>
          <button type="button" className="btn-primary" disabled={!elegido || yendo} onClick={ir}>{yendo ? 'Abriendo tu banco…' : `Ir a ${elegido || 'mi banco'}`}</button>
        </div>
      </div>
    </Modal>
  );
};

export const Bancos: React.FC<{ version: number; onCambio: () => void }> = ({ version, onCambio }) => {
  const { showToast } = useToast();
  const [datos, setDatos] = useState<{ configurado: boolean; enlaces: EnlaceBanco[] } | null>(null);
  const [conectar, setConectar] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState('');

  const cargar = () => finanzasApi.bancos().then(setDatos).catch(() => setDatos({ configurado: false, enlaces: [] }));
  useEffect(() => { void cargar(); }, [version]);
  // Tras conectar, la primera sincronización va en segundo plano: se refresca un par de veces
  useEffect(() => {
    if (!datos?.enlaces.some((e) => !e.ultimaSync && e.estado === 'activo')) return;
    const t = setTimeout(() => { void cargar(); onCambio(); }, 8000);
    return () => clearTimeout(t);
  }, [datos]);

  const sincronizar = async (e: EnlaceBanco) => {
    setOcupado(e.id);
    try {
      const r = await finanzasApi.sincronizarBanco(e.id);
      const partes = [r.nuevos && `${r.nuevos} gastos`, r.ingresos && `${r.ingresos} ingresos`, r.enlazados && `${r.enlazados} ya apuntados a mano`].filter(Boolean);
      showToast({ title: `${e.banco} al día`, message: partes.length ? `Nuevos: ${partes.join(', ')}.` : 'No había movimientos nuevos.', type: 'success' });
      onCambio();
    } catch (err: any) {
      showToast({ title: 'No se pudo sincronizar', message: err.message, type: 'error' });
      void cargar();
    } finally {
      setOcupado('');
    }
  };
  const desconectar = async (e: EnlaceBanco) => {
    if (!window.confirm(`¿Desconectar ${e.banco}?\n\nSe retira el permiso. Los movimientos que ya se trajeron se quedan en la app.`)) return;
    try {
      await finanzasApi.desconectarBanco(e.id);
      showToast({ title: `${e.banco} desconectado`, type: 'success' });
      onCambio();
    } catch (err: any) {
      showToast({ title: 'No se pudo desconectar', message: err.message, type: 'error' });
    }
  };

  if (!datos) return null;
  return (
    <div className="fz-card">
      <h3>
        <span><Link2 size={17} style={{ verticalAlign: -3 }} /> Bancos conectados</span>
        {datos.configurado && <button className="btn-primary btn-sm" onClick={() => setConectar('')}>Conectar banco</button>}
      </h3>
      {!datos.configurado ? (
        <div className="fz-note">Falta terminar el registro en Enable Banking. Cuando esté, aquí podrás conectar tus bancos y los movimientos llegarán solos 4 veces al día.</div>
      ) : datos.enlaces.length === 0 ? (
        <div className="fz-empty"><b>Ningún banco conectado</b>Conecta tu banco y los gastos, ingresos y saldos llegarán solos, sin pasar CSV.</div>
      ) : (
        <div className="fz-list">
          {datos.enlaces.map((e) => {
            const caducado = e.estado !== 'activo';
            const pronto = !caducado && e.diasRestantes !== null && e.diasRestantes <= 10;
            return (
              <div key={e.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border-subtle)' }}>
                <div className="fz-row" style={{ borderBottom: 0, padding: 0 }}>
                  <div className="fz-dot" style={{ background: caducado ? 'var(--danger-bg)' : 'var(--primary-50)' }}>{caducado ? <AlertTriangle size={16} color="var(--danger-text)" /> : '🏦'}</div>
                  <div className="fz-row-main">
                    <div className="fz-row-title">{e.banco}</div>
                    <div className="fz-row-sub">
                      {caducado ? <span className="fz-neg">Permiso caducado: vuelve a conectarlo</span> : <>Última sincronización: {haceCuanto(e.ultimaSync)}{e.diasRestantes !== null ? ` · permiso ${pronto ? 'caduca' : 'válido'} en ${e.diasRestantes} días` : ''}</>}
                    </div>
                  </div>
                  <div className="fz-row-btns">
                    {caducado || pronto ? (
                      <button className="btn-primary btn-sm" onClick={() => setConectar(e.banco)}>Renovar</button>
                    ) : (
                      <button className="fz-icon-btn" disabled={ocupado === e.id} onClick={() => sincronizar(e)} title="Sincronizar ahora"><RefreshCw size={16} className={ocupado === e.id ? 'spin' : ''} /></button>
                    )}
                    <button className="fz-icon-btn" onClick={() => desconectar(e)} title="Desconectar"><Unlink size={16} /></button>
                  </div>
                </div>
                {e.error && !caducado && <div className="fz-sub fz-neg" style={{ marginLeft: 46 }}>Último aviso: {e.error}</div>}
                {e.cuentas.length > 0 && (
                  <div className="fz-sub" style={{ marginLeft: 46 }}>
                    {e.cuentas.map((c) => `${c.cuenta || c.nombre || 'Cuenta'}${c.iban ? ` (…${c.iban})` : ''}`).join(' · ')}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {conectar !== null && <ConectarModal preseleccion={conectar || undefined} onCerrar={() => setConectar(null)} />}
    </div>
  );
};

// Aviso en el inicio cuando hay que renovar un permiso
export const AvisoBancos: React.FC<{ version: number; irA: () => void }> = ({ version, irA }) => {
  const [avisos, setAvisos] = useState<EnlaceBanco[]>([]);
  useEffect(() => {
    finanzasApi.bancos().then((d) => setAvisos(d.enlaces.filter((e) => e.estado !== 'activo' || (e.diasRestantes !== null && e.diasRestantes <= 10)))).catch(() => setAvisos([]));
  }, [version]);
  if (!avisos.length) return null;
  return (
    <div className="fz-error" style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap' }}>
      <span><AlertTriangle size={15} style={{ verticalAlign: -3 }} /> {avisos.map((a) => a.banco).join(', ')}: {avisos.some((a) => a.estado !== 'activo') ? 'el permiso ha caducado y ya no llegan movimientos' : 'el permiso caduca pronto'}.</span>
      <button className="btn-secondary btn-sm" onClick={irA}>Renovar</button>
    </div>
  );
};

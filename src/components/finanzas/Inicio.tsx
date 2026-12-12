import React, { useEffect, useMemo, useState } from 'react';
import { Chart as ChartJS, BarElement, CategoryScale, LinearScale, Tooltip, Legend } from 'chart.js';
import { Bar } from 'react-chartjs-2';
import { ArrowDownCircle, ArrowUpCircle, PiggyBank, Landmark, Plus, FileSpreadsheet, RefreshCw } from 'lucide-react';
import { useExpenseContext } from '../../context/ExpenseContext';
import { CATEGORY_MAP } from '../../constants/categories';
import type { CategoryId } from '../../types/expense';
import { finanzasApi, euros, nombreMes, INGRESO_CATS, TIPOS_CUENTA, type Resumen } from '../../services/finanzas';
import type { Vista } from './Navegacion';

ChartJS.register(BarElement, CategoryScale, LinearScale, Tooltip, Legend);

interface Props {
  version: number;
  onNuevoGasto: () => void;
  onNuevoIngreso: () => void;
  irA: (v: Vista) => void;
}

// Panel central: lo que entra, lo que sale, lo que ahorras y cuánto tienes, todo en una pantalla
export const Inicio: React.FC<Props> = ({ version, onNuevoGasto, onNuevoIngreso, irA }) => {
  const { filters, expenses } = useExpenseContext();
  const [datos, setDatos] = useState<Resumen | null>(null);
  const [error, setError] = useState('');
  const [cargando, setCargando] = useState(true);

  const cargar = () => {
    setCargando(true);
    finanzasApi
      .resumen(12)
      .then((r) => { setDatos(r); setError(''); })
      .catch((e) => setError(e.message))
      .finally(() => setCargando(false));
  };
  // Se recarga al cambiar algo (version) y cuando cambian los gastos (alta, edición, bot…)
  useEffect(cargar, [version, expenses.length]);

  const mes = useMemo(() => {
    const ahora = new Date();
    const y = filters.selectedMonth === -1 ? ahora.getFullYear() : filters.selectedYear;
    const m = filters.selectedMonth === -1 ? ahora.getMonth() : filters.selectedMonth;
    return `${y}-${String(m + 1).padStart(2, '0')}`;
  }, [filters.selectedYear, filters.selectedMonth]);

  if (cargando && !datos) return <div className="fz-card fz-empty">Cargando tu resumen…</div>;
  if (error && !datos) return <div className="fz-card fz-error">No se pudo cargar el resumen: {error}</div>;
  if (!datos) return null;

  const fila = datos.meses.find((x) => x.month === mes) || { month: mes, ingresos: 0, gastos: 0, ahorro: 0 };
  const tasa = fila.ingresos > 0 ? Math.round((fila.ahorro / fila.ingresos) * 100) : null;
  const cats = datos.porCategoria.filter((c) => c.month === mes && c.total > 0).sort((a, b) => b.total - a.total);
  const maxCat = cats.length ? cats[0].total : 1;
  const conDatos = datos.meses.filter((m) => m.ingresos || m.gastos);
  const mediaAhorro = conDatos.length ? conDatos.reduce((a, m) => a + m.ahorro, 0) / conDatos.length : 0;
  const nombreCuenta = (id: string | null) => datos.cuentas.find((c) => c.id === id)?.name;

  const oscuro = document.documentElement.getAttribute('data-theme') === 'dark';
  const textoEje = oscuro ? '#94a3b8' : '#64748b';
  const rejilla = oscuro ? 'rgba(148,163,184,0.12)' : 'rgba(100,116,139,0.12)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="fz-head">
        <div>
          <h2>Tu dinero en {nombreMes(mes)}</h2>
          <p>Gastos, ingresos y cuentas en un solo sitio.</p>
        </div>
        <div className="fz-actions">
          <button className="btn-primary" onClick={onNuevoGasto}><Plus size={16} /> Gasto</button>
          <button className="btn-secondary" onClick={onNuevoIngreso}><Plus size={16} /> Ingreso</button>
        </div>
      </div>

      <button className="fz-subir" onClick={() => irA('importar')}>
        <span className="fz-subir-ico"><FileSpreadsheet size={22} /></span>
        <span className="fz-subir-txt">
          <b>Subir el Excel del banco</b>
          <span>Descarga tus movimientos del banco y súbelos aquí: entran todos de golpe y sin repetir.</span>
        </span>
        <span className="fz-subir-btn">Subir</span>
      </button>

      <div className="fz-grid">
        <div className="fz-card">
          <div className="fz-label"><ArrowUpCircle size={14} style={{ verticalAlign: -2 }} /> Ingresos</div>
          <div className="fz-big fz-pos">{euros(fila.ingresos)}</div>
          <div className="fz-sub">{fila.ingresos ? 'este mes' : 'Aún no has apuntado ingresos'}</div>
        </div>
        <div className="fz-card">
          <div className="fz-label"><ArrowDownCircle size={14} style={{ verticalAlign: -2 }} /> Gastos</div>
          <div className="fz-big fz-neg">{euros(fila.gastos)}</div>
          <div className="fz-sub">ya restadas las devoluciones</div>
        </div>
        <div className="fz-card">
          <div className="fz-label"><PiggyBank size={14} style={{ verticalAlign: -2 }} /> Ahorro</div>
          <div className={`fz-big ${fila.ahorro >= 0 ? 'fz-pos' : 'fz-neg'}`}>{euros(fila.ahorro)}</div>
          <div className="fz-sub">{tasa !== null ? `${tasa} % de lo que entró` : `media: ${euros(Math.round(mediaAhorro * 100) / 100)} al mes`}</div>
        </div>
        <div className="fz-card" style={{ cursor: 'pointer' }} onClick={() => irA('cuentas')}>
          <div className="fz-label"><Landmark size={14} style={{ verticalAlign: -2 }} /> Saldo en cuentas</div>
          <div className="fz-big">{euros(datos.saldoTotal)}</div>
          <div className="fz-sub">{datos.cuentas.length ? `${datos.cuentas.length} cuenta(s)` : 'Añade tus cuentas para verlo'}</div>
        </div>
      </div>

      <div className="fz-two">
        <div className="fz-card">
          <h3>Ingresos y gastos, último año
            <button className="fz-icon-btn" onClick={cargar} title="Actualizar"><RefreshCw size={15} /></button>
          </h3>
          <div className="fz-chart">
            <Bar
              data={{
                labels: datos.meses.map((m) => nombreMes(m.month, true)),
                datasets: [
                  { label: 'Ingresos', data: datos.meses.map((m) => m.ingresos), backgroundColor: '#10b981', borderRadius: 6 },
                  { label: 'Gastos', data: datos.meses.map((m) => m.gastos), backgroundColor: '#f43f5e', borderRadius: 6 },
                ],
              }}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                  legend: { labels: { color: textoEje, usePointStyle: true } },
                  tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${euros(Number(c.raw))}` } },
                },
                scales: {
                  x: { ticks: { color: textoEje }, grid: { display: false } },
                  y: { ticks: { color: textoEje, callback: (v) => `${Number(v).toLocaleString('es-ES')} €` }, grid: { color: rejilla } },
                },
              }}
            />
          </div>
        </div>

        <div className="fz-card">
          <h3>En qué se va este mes</h3>
          {cats.length === 0 ? (
            <div className="fz-empty">Sin gastos este mes.</div>
          ) : (
            <div className="fz-list">
              {cats.slice(0, 7).map((c) => {
                const info = CATEGORY_MAP[c.categoryId as CategoryId];
                return (
                  <div key={c.categoryId} style={{ padding: '6px 0' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.88rem' }}>
                      <span style={{ fontWeight: 600 }}>{info?.name || c.categoryId}</span>
                      <span className="fz-amount">{euros(c.total)}</span>
                    </div>
                    <div className="fz-bar"><i style={{ width: `${(c.total / maxCat) * 100}%`, background: info?.color || '#64748b' }} /></div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="fz-two">
        <div className="fz-card">
          <h3>Últimos movimientos</h3>
          {datos.ultimos.length === 0 ? (
            <div className="fz-empty"><b>Todavía no hay movimientos</b>Apunta un gasto o sube el Excel del banco.</div>
          ) : (
            <div className="fz-list">
              {datos.ultimos.map((u) => {
                const ing = u.kind === 'income';
                const info = ing ? null : CATEGORY_MAP[u.categoryId as CategoryId];
                const ic = ing ? INGRESO_CATS.find((x) => x.id === u.categoryId) : null;
                const cuenta = nombreCuenta(u.accountId);
                return (
                  <div className="fz-row" key={`${u.kind}-${u.id}`}>
                    <div className="fz-dot" style={{ background: ing ? 'var(--success-bg)' : info?.bgColor || 'var(--bg-muted)', color: info?.color }}>
                      {ing ? ic?.emoji || '💶' : u.kind === 'refund' ? '↩️' : (info?.name || '?').slice(0, 1)}
                    </div>
                    <div className="fz-row-main">
                      <div className="fz-row-title">{u.description}</div>
                      <div className="fz-row-sub">{u.date.split('-').reverse().join('/')} · {ing ? ic?.name || 'Ingreso' : u.kind === 'refund' ? 'Devolución' : info?.name}{cuenta ? ` · ${cuenta}` : ''}</div>
                    </div>
                    <div className={`fz-amount ${ing || u.kind === 'refund' ? 'fz-pos' : ''}`}>{ing || u.kind === 'refund' ? '+' : '−'}{euros(u.amount)}</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="fz-card">
          <h3>Cuentas <button className="btn-secondary btn-sm" onClick={() => irA('cuentas')}>Gestionar</button></h3>
          {datos.cuentas.length === 0 ? (
            <div className="fz-empty"><b>Sin cuentas todavía</b>Añade tu banco, la tarjeta o el efectivo para ver el saldo de cada uno.</div>
          ) : (
            <div className="fz-list">
              {datos.cuentas.map((c) => (
                <div className="fz-row" key={c.id}>
                  <div className="fz-dot" style={{ background: `${c.color}22`, color: c.color }}>{TIPOS_CUENTA.find((t) => t.id === c.kind)?.emoji || '🏦'}</div>
                  <div className="fz-row-main">
                    <div className="fz-row-title">{c.name}</div>
                    <div className="fz-row-sub">{c.bank || TIPOS_CUENTA.find((t) => t.id === c.kind)?.name}</div>
                  </div>
                  <div className="fz-amount">{c.balance === null ? <span className="fz-muted">sin saldo</span> : euros(c.balance)}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

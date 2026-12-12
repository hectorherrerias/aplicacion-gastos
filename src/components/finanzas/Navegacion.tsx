import React from 'react';
import { LayoutDashboard, Receipt, TrendingUp, Landmark, FileSpreadsheet, MessageCircle } from 'lucide-react';

export type Vista = 'inicio' | 'gastos' | 'ingresos' | 'cuentas' | 'importar' | 'preguntar';
export const VISTAS: Vista[] = ['inicio', 'gastos', 'ingresos', 'cuentas', 'importar', 'preguntar'];

const TABS: { id: Vista; label: string; icon: React.ReactNode }[] = [
  { id: 'inicio', label: 'Inicio', icon: <LayoutDashboard size={16} /> },
  { id: 'importar', label: 'Subir Excel', icon: <FileSpreadsheet size={16} /> },
  { id: 'gastos', label: 'Gastos', icon: <Receipt size={16} /> },
  { id: 'ingresos', label: 'Ingresos', icon: <TrendingUp size={16} /> },
  { id: 'cuentas', label: 'Cuentas', icon: <Landmark size={16} /> },
  { id: 'preguntar', label: 'Preguntar', icon: <MessageCircle size={16} /> },
];

export const Navegacion: React.FC<{ vista: Vista; onCambiar: (v: Vista) => void }> = ({ vista, onCambiar }) => (
  <nav className="fz-nav" aria-label="Secciones">
    {TABS.map((t) => (
      <button key={t.id} className={`fz-tab${vista === t.id ? ' on' : ''}${t.id === 'importar' ? ' fz-tab-subir' : ''}`} onClick={() => onCambiar(t.id)} aria-current={vista === t.id ? 'page' : undefined}>
        {t.icon}
        {t.label}
      </button>
    ))}
  </nav>
);

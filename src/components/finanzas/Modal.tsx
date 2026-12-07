import React, { useEffect } from 'react';
import { X } from 'lucide-react';

export const Modal: React.FC<{ titulo: string; onCerrar: () => void; children: React.ReactNode }> = ({ titulo, onCerrar, children }) => {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onCerrar();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onCerrar]);
  return (
    <div className="fz-overlay" onMouseDown={(e) => e.target === e.currentTarget && onCerrar()}>
      <div className="fz-modal" role="dialog" aria-modal="true" aria-label={titulo}>
        <h3>
          {titulo}
          <button className="fz-icon-btn" onClick={onCerrar} aria-label="Cerrar"><X size={18} /></button>
        </h3>
        {children}
      </div>
    </div>
  );
};

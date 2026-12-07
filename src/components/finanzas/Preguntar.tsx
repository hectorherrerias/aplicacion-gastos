import React, { useRef, useState } from 'react';
import { Send, Sparkles } from 'lucide-react';
import { finanzasApi } from '../../services/finanzas';

const SUGERENCIAS = [
  '¿Cuánto he gastado este mes y en qué?',
  '¿Gasto más que el mes pasado?',
  '¿Cuánto llevo gastado en comida?',
  '¿Cuánto he ahorrado este año?',
  '¿Dónde se me va más el dinero?',
];

// Preguntas a la IA del mini PC (Ollama). Los datos se resumen en el servidor y no salen de casa.
export const Preguntar: React.FC = () => {
  const [texto, setTexto] = useState('');
  const [hilo, setHilo] = useState<{ q: string; a?: string; err?: boolean }[]>([]);
  const [pensando, setPensando] = useState(false);
  const fin = useRef<HTMLDivElement>(null);

  const preguntar = async (q: string) => {
    const pregunta = q.trim();
    if (!pregunta || pensando) return;
    setTexto('');
    setPensando(true);
    setHilo((h) => [...h, { q: pregunta }]);
    try {
      const a = await finanzasApi.preguntar(pregunta);
      setHilo((h) => h.map((x, i) => (i === h.length - 1 ? { ...x, a } : x)));
    } catch (e: any) {
      setHilo((h) => h.map((x, i) => (i === h.length - 1 ? { ...x, a: e.message, err: true } : x)));
    } finally {
      setPensando(false);
      setTimeout(() => fin.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 50);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="fz-head">
        <div>
          <h2><Sparkles size={20} style={{ verticalAlign: -3, color: 'var(--primary-600)' }} /> Pregunta por tu dinero</h2>
          <p>La IA corre en tu mini PC: tus movimientos no salen de casa. Es un modelo pequeño, así que tarda unos segundos y puede equivocarse: comprueba las cifras importantes.</p>
        </div>
      </div>
      <div className="fz-card">
        <form className="fz-ask" onSubmit={(e) => { e.preventDefault(); preguntar(texto); }}>
          <input className="fz-input" value={texto} maxLength={300} onChange={(e) => setTexto(e.target.value)} placeholder="Ej.: ¿cuánto gasté en Mercadona en noviembre?" />
          <button className="btn-primary" type="submit" disabled={pensando || !texto.trim()}><Send size={16} /> {pensando ? 'Pensando…' : 'Preguntar'}</button>
        </form>
        {hilo.length === 0 && (
          <div className="fz-chips" style={{ marginTop: 14 }}>
            {SUGERENCIAS.map((s) => <button key={s} className="fz-chip" onClick={() => preguntar(s)}>{s}</button>)}
          </div>
        )}
        <div className="fz-qa">
          {hilo.map((x, i) => (
            <React.Fragment key={i}>
              <div className="fz-q">{x.q}</div>
              {x.a !== undefined ? <div className={`fz-a${x.err ? ' err' : ''}`}>{x.a}</div> : <div className="fz-a fz-muted">Pensando…</div>}
            </React.Fragment>
          ))}
          <div ref={fin} />
        </div>
      </div>
    </div>
  );
};

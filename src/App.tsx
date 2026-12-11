import React, { useEffect, useState } from 'react';
import { ThemeProvider } from './context/ThemeContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ExpenseProvider, useExpenseContext } from './context/ExpenseContext';
import { ToastProvider, useToast } from './components/ui/Toast';
import { Header } from './components/layout/Header';
import { KpiCards } from './components/kpi/KpiCards';
import { ChartsSection } from './components/charts/ChartsSection';
import { TransactionHistory } from './components/history/TransactionHistory';
import { ExpenseFormModal } from './components/forms/ExpenseFormModal';
import { BudgetModal } from './components/modals/BudgetModal';
import { RecurringModal } from './components/modals/RecurringModal';
import { LoginPage } from './components/auth/LoginPage';
import type { Expense, TransactionType } from './types/expense';
import { Navegacion, VISTAS, type Vista } from './components/finanzas/Navegacion';
import { Inicio } from './components/finanzas/Inicio';
import { Ingresos, IngresoModal } from './components/finanzas/Ingresos';
import { Cuentas } from './components/finanzas/Cuentas';
import { Importar } from './components/finanzas/Importar';
import { Preguntar } from './components/finanzas/Preguntar';
import './App.css';
import './components/finanzas/finanzas.css';

// La sección abierta va en la dirección (#ingresos…) para que recargar o volver atrás no te saque de ella
const vistaDeUrl = (): Vista => {
  const h = window.location.hash.replace('#', '') as Vista;
  return VISTAS.includes(h) ? h : 'inicio';
};

const MainDashboard: React.FC = () => {
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isBudgetModalOpen, setIsBudgetModalOpen] = useState(false);
  const [isRecurringModalOpen, setIsRecurringModalOpen] = useState(false);
  const [expenseToEdit, setExpenseToEdit] = useState<Expense | null>(null);
  const [modalDefaultType, setModalDefaultType] = useState<TransactionType>('expense');
  const [vista, setVista] = useState<Vista>(vistaDeUrl);
  const [version, setVersion] = useState(0);
  const [nuevoIngreso, setNuevoIngreso] = useState(false);
  const { reloadData } = useExpenseContext();
  const { showToast } = useToast();

  // Vuelta desde la web del banco (?banco=ok|error&msg=…): se avisa y se limpia la dirección
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const banco = q.get('banco');
    if (!banco) return;
    showToast({ title: banco === 'ok' ? 'Banco conectado' : 'No se conectó el banco', message: q.get('msg') || '', type: banco === 'ok' ? 'success' : 'error', duration: 8000 });
    window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    setVersion((n) => n + 1);
  }, []);

  useEffect(() => {
    const alCambiar = () => setVista(vistaDeUrl());
    window.addEventListener('hashchange', alCambiar);
    return () => window.removeEventListener('hashchange', alCambiar);
  }, []);
  const irA = (v: Vista) => {
    if (v !== vista) window.location.hash = v;
    setVista(v);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  // Tras importar o borrar una cuenta cambian también los gastos: se recarga todo
  const huboCambios = () => {
    setVersion((n) => n + 1);
    void reloadData();
  };

  const handleOpenAdd = (type: TransactionType = 'expense') => {
    setExpenseToEdit(null);
    setModalDefaultType(type);
    setIsAddModalOpen(true);
  };

  const handleEditExpense = (expense: Expense) => {
    setExpenseToEdit(expense);
    setModalDefaultType(expense.type === 'refund' ? 'refund' : 'expense');
    setIsAddModalOpen(true);
  };

  const handleCloseAddModal = () => {
    setIsAddModalOpen(false);
    setExpenseToEdit(null);
  };

  return (
    <div className="app-container">
      {/* Top Sticky Header */}
      <Header
        onOpenAddModal={handleOpenAdd}
        onOpenBudgetModal={() => setIsBudgetModalOpen(true)}
        onOpenRecurringModal={() => setIsRecurringModalOpen(true)}
      />

      <Navegacion vista={vista} onCambiar={irA} />

      {/* Main Content Area */}
      <main className="main-content">
        {vista === 'inicio' && (
          <Inicio version={version} onNuevoGasto={() => handleOpenAdd('expense')} onNuevoIngreso={() => setNuevoIngreso(true)} irA={irA} />
        )}
        {vista === 'ingresos' && <Ingresos version={version} onCambio={huboCambios} />}
        {vista === 'cuentas' && <Cuentas version={version} onCambio={huboCambios} />}
        {vista === 'importar' && <Importar version={version} onCambio={huboCambios} irA={irA} />}
        {vista === 'preguntar' && <Preguntar />}

        {vista === 'gastos' && (
          <>
            {/* 1. KPI Summary Cards */}
            <section aria-label="Resumen de métricas y KPIs">
              <KpiCards onOpenBudgetModal={() => setIsBudgetModalOpen(true)} />
            </section>

            {/* 2. Visual Analytics & Charts */}
            <section aria-label="Visualización gráfica de gastos">
              <ChartsSection />
            </section>

            {/* 3. Transaction History Table */}
            <section aria-label="Historial de movimientos y transacciones">
              <TransactionHistory
                onEditExpense={handleEditExpense}
                onOpenAddModal={() => handleOpenAdd('expense')}
              />
            </section>
          </>
        )}
      </main>

      {/* Mobile Floating Action Button (FAB) */}
      <button
        onClick={() => handleOpenAdd('expense')}
        className="mobile-fab animate-slide-up"
        aria-label="Añadir nuevo movimiento"
      >
        <span className="fab-icon-wrapper">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="12" y1="5" x2="12" y2="19"></line>
            <line x1="5" y1="12" x2="19" y2="12"></line>
          </svg>
        </span>
        <span className="fab-text">Nuevo Movimiento</span>
      </button>

      {/* Modals */}
      <ExpenseFormModal
        isOpen={isAddModalOpen}
        onClose={handleCloseAddModal}
        expenseToEdit={expenseToEdit}
        defaultType={modalDefaultType}
      />

      <BudgetModal
        isOpen={isBudgetModalOpen}
        onClose={() => setIsBudgetModalOpen(false)}
      />

      <RecurringModal
        isOpen={isRecurringModalOpen}
        onClose={() => setIsRecurringModalOpen(false)}
      />

      {nuevoIngreso && <IngresoModal onCerrar={() => setNuevoIngreso(false)} onGuardado={() => setVersion((n) => n + 1)} />}
    </div>
  );
};

const AppContent: React.FC = () => {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--bg-app)',
        gap: '16px',
        color: 'var(--text-muted)',
        fontFamily: "'Plus Jakarta Sans', sans-serif"
      }}>
        <div style={{
          width: '40px',
          height: '40px',
          border: '3px solid var(--border-color)',
          borderTopColor: '#059669',
          borderRadius: '50%',
          animation: 'spin 0.8s linear infinite'
        }} />
        <p style={{ fontWeight: 600, fontSize: '0.92rem' }}>Cargando GastosPro...</p>
        <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <LoginPage />;
  }

  return (
    <ExpenseProvider>
      <MainDashboard />
    </ExpenseProvider>
  );
};

export default function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <AppContent />
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

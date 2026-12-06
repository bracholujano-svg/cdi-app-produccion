import React, { Suspense, lazy } from 'react';

const AdvancedExecutiveDashboard = lazy(() => import('../modals/AdvancedExecutiveDashboard'));

/**
 * IndicatorsDrawer: Renderiza los Indicadores Operativos (Resumen, Operaciones, Analítica-IA)
 * exclusivamente dentro del Drawer lateral deslizable de la vista del Planificador.
 */
export default function IndicatorsDrawer({ 
  isOpen, 
  onClose, 
  orders = [], 
  coordinationAlerts = []
}) {
  if (!isOpen) return null;

  return (
    <Suspense fallback={null}>
      <AdvancedExecutiveDashboard 
        orders={orders}
        coordinationAlerts={coordinationAlerts}
        onClose={onClose}
        asDrawer={true}
        isOpen={isOpen}
      />
    </Suspense>
  );
}

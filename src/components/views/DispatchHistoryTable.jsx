import React, { useState, useMemo, useEffect } from 'react';
import {
  Truck,
  CheckCircle2,
  Search,
  Calendar,
  FileText,
  Table,
  Grid,
  Printer,
  PackageCheck,
  FileSpreadsheet
} from 'lucide-react';
import OrderCard from '../orders/OrderCard';
import { useAppContext } from '../../context/AppContext';
import { LABEL_PAGE_PRESETS, printDispatchLabelsOrSheet } from '../../utils/colorQrHelper';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { matchesFlexibleSearch } from '../../utils/searchFilter';
import {
  buildDispatchPackagesDataset,
  exportDispatchAuditToExcel,
  exportDispatchAuditToPdf,
  formatAuditDateTime
} from '../../utils/dispatchAuditHelper';

function DispatchHistoryTable({
  filteredOrders = [],
  groupedArray = [],
  paginatedGroups = [],
  gridColsClass = '',
  totalPages = 1,
  currentPage = 1,
  setCurrentPage,
  onSelectGroup,
  onSelectOrder,
  ordersByPedidoMap,
  viewFilter = 'DESPACHADOS',
  areaFilter = 'Todas',
  inventoryReservations,
  onOpenMaterialsAlert
}) {
  const { packingLists, orders, setShowDispatchReceptionModal } = useAppContext();

  const [displayMode, setDisplayMode] = useState('table'); // 'table' | 'grid'
  const [tableSearch, setTableSearch] = useState('');
  const debouncedTableSearch = useDebouncedValue(tableSearch, 250);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [responsibleFilter, setResponsibleFilter] = useState('TODOS');
  const [originFilter, setOriginFilter] = useState('TODOS'); // 'TODOS' | 'BULTO_QR' | 'HISTORICO_PEDIDO'
  const [visibleTableRows, setVisibleTableRows] = useState(30);
  const [selectedPaperPreset, setSelectedPaperPreset] = useState('100x80');
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    setVisibleTableRows(30);
  }, [debouncedTableSearch, dateFrom, dateTo, responsibleFilter, originFilter, filteredOrders.length]);

  // Dataset consolidado de bultos y recepción para enriquecer cada fila histórica sin costo O(N*M)
  const auditDataset = useMemo(
    () => buildDispatchPackagesDataset(packingLists, orders),
    [packingLists, orders]
  );

  const auditByPedidoMap = useMemo(() => {
    const map = new Map();
    auditDataset.allDeliveredPackages.forEach((pkg) => {
      if (!map.has(pkg.pedidoNum)) map.set(pkg.pedidoNum, []);
      map.get(pkg.pedidoNum).push(pkg);
    });
    return map;
  }, [auditDataset.allDeliveredPackages]);

  const responsibleOptions = useMemo(() => {
    const set = new Set();
    filteredOrders.forEach((o) => {
      const log = o?.datos_logistica || {};
      if (log.despachadoPor) set.add(log.despachadoPor);
      if (log.nombreChofer) set.add(log.nombreChofer);
      if (o?.recepcionDespachos?.recibidoPorNombre) {
        set.add(o.recepcionDespachos.recibidoPorNombre);
      }
    });
    auditDataset.allDeliveredPackages.forEach((p) => {
      if (p.recibidoPorNombre) set.add(p.recibidoPorNombre);
      if (p.despachadoPor) set.add(p.despachadoPor);
    });
    return Array.from(set).sort();
  }, [filteredOrders, auditDataset.allDeliveredPackages]);

  const handlePrintFromHistory = (itemsToPrint, mode = 'ETIQUETAS_DESPACHO') => {
    const list = Array.isArray(itemsToPrint) ? itemsToPrint : [itemsToPrint];
    if (list.length === 0) return;
    const first = list[0] || {};
    const log = first.datos_logistica || {};
    const presetToUse =
      mode === 'REMISION_DESPACHO' && selectedPaperPreset === '100x80'
        ? 'letter'
        : selectedPaperPreset;
    printDispatchLabelsOrSheet(
      {
        order_no: first.pedidoNum || 'S/O',
        client_name: first.cliente || 'CLIENTE CDI',
        project_name: first.nombre_proyecto || 'DESPACHO PLANTA',
        remision:
          log.guiaRemesa ||
          first.resumenEmpaque?.codigoRemision ||
          `REM-${first.pedidoNum || 'CDI'}`,
        numero_empaque: log.numeroEmpaque || first.resumenEmpaque?.numeroEmpaque || '',
        carrier: log.empresaTransporte || log.tipoTransporte || 'Transporte CDI',
        plate: log.placaMarca || 'S/P',
        driver_name: log.nombreChofer || 'Conductor Autorizado',
        destination: first.cliente || 'CLIENTE CDI',
        receiver_name: first.cliente || 'CLIENTE CDI',
        dispatched_at: first.fechaDespacho || Date.now(),
        items: list.map((o) => ({
          order_no: o.pedidoNum,
          item_code: o.codArticulo || 'S/C',
          part_description: o.nombre || 'PIEZA DESPACHADA',
          quantity: Number(o.cantidad || 1),
          area: 'DESPACHADO'
        }))
      },
      {
        dispatchMode: mode,
        presetId: presetToUse,
        orientation:
          presetToUse === 'letter' || presetToUse === 'a4' ? 'portrait' : 'landscape'
      }
    );
  };

  // Total de unidades despachadas
  const totalUnidades = useMemo(
    () => filteredOrders.reduce((sum, o) => sum + (parseInt(o.cantidad) || 1), 0),
    [filteredOrders]
  );

  // Filtrado de la tabla histórica con búsqueda flexible, rango de fechas y responsable
  const tableRows = useMemo(() => {
    const fromMs = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : null;
    const toMs = dateTo ? new Date(`${dateTo}T23:59:59`).getTime() : null;

    return filteredOrders.filter((o) => {
      if (!o) return false;
      const log = o.datos_logistica || {};
      const pedPkgs = auditByPedidoMap.get(String(o.pedidoNum || '').trim().toUpperCase()) || [];
      const firstRecPkg = pedPkgs.find((p) => p.recibidoAt) || pedPkgs[0];

      if (debouncedTableSearch.trim()) {
        const matched = matchesFlexibleSearch(debouncedTableSearch, [
          o.pedidoNum,
          o.cliente,
          o.codArticulo,
          o.nombre,
          log.nombreChofer,
          log.placaMarca,
          log.guiaRemesa,
          log.numeroEmpaque,
          log.empresaTransporte,
          log.despachadoPor,
          o.recepcionDespachos?.recibidoPorNombre,
          firstRecPkg?.recibidoPorNombre,
          firstRecPkg?.entregadoPor,
          firstRecPkg?.codigoPaquete
        ]);
        if (!matched) return false;
      }

      if (responsibleFilter !== 'TODOS') {
        const respMatch =
          log.despachadoPor === responsibleFilter ||
          log.nombreChofer === responsibleFilter ||
          o.recepcionDespachos?.recibidoPorNombre === responsibleFilter ||
          pedPkgs.some(
            (p) =>
              p.recibidoPorNombre === responsibleFilter ||
              p.despachadoPor === responsibleFilter
          );
        if (!respMatch) return false;
      }

      if (fromMs || toMs) {
        const refMs = o.fechaDespacho ? new Date(o.fechaDespacho).getTime() : 0;
        if (fromMs && (!refMs || refMs < fromMs)) return false;
        if (toMs && (!refMs || refMs > toMs)) return false;
      }

      if (originFilter !== 'TODOS') {
        const hasQrPkg = pedPkgs.length > 0;
        if (originFilter === 'BULTO_QR' && !hasQrPkg) return false;
        if (originFilter === 'HISTORICO_PEDIDO' && hasQrPkg) return false;
      }

      return true;
    });
  }, [filteredOrders, debouncedTableSearch, dateFrom, dateTo, responsibleFilter, originFilter, auditByPedidoMap]);

  const renderedTableRows = useMemo(
    () => tableRows.slice(0, visibleTableRows),
    [tableRows, visibleTableRows]
  );

  // Construir filas exportables combinando bultos QR cubiertos y despachos históricos no cubiertos
  const exportablePackageRows = useMemo(() => {
    const visiblePedidos = new Set(
      tableRows.map((o) => String(o?.pedidoNum || '').trim().toUpperCase()).filter(Boolean)
    );
    const matchingPkgs = auditDataset.allDeliveredPackages
      .filter((p) => visiblePedidos.has(p.pedidoNum))
      .map((p) => ({ ...p, origenRegistro: 'BULTO_QR' }));

    const coveredPedidos = new Set(matchingPkgs.map((p) => p.pedidoNum));
    const coveredOrderIds = new Set();
    matchingPkgs.forEach((p) => {
      (p.linkedOrders || []).forEach((lo) => {
        if (lo?.id) coveredOrderIds.add(String(lo.id));
      });
    });

    const historicalFallbackRows = tableRows
      .filter((o) => {
        const pedKey = String(o?.pedidoNum || '').trim().toUpperCase();
        if (o?.id && coveredOrderIds.has(String(o.id))) return false;
        if (pedKey && coveredPedidos.has(pedKey)) return false;
        return true;
      })
      .map((o) => {
        const log = o.datos_logistica || {};
        return {
          origenRegistro: 'HISTORICO_PEDIDO',
          pedidoNum: o.pedidoNum,
          cliente: o.cliente || '',
          numeroEmpaque: log.numeroEmpaque || o.resumenEmpaque?.numeroEmpaque || 'HISTÓRICO',
          codigoRemision: log.guiaRemesa || o.resumenEmpaque?.codigoRemision || `REM-${o.pedidoNum}`,
          codigoPaquete: (o.resumenEmpaque?.bultosProducto || []).join(', ') || `ÍTEM ${o.codArticulo || 'S/C'}`,
          consecutivo: 1,
          totalBultosPedido: o.resumenEmpaque?.totalBultosPedido || 1,
          codigoUnicoPedido: o.codArticulo || o.pedidoNum,
          tipoEmpaque: 'HISTÓRICO',
          productosResumen: `${o.codArticulo || 'S/C'} · ${o.nombre || ''} × ${o.cantidad || 1}`,
          unidadesTotalesBulto: Number(o.cantidad) || 1,
          estadoEfectivo: 'DESPACHADO',
          entregadoPor: 'EMPAQUE / PLANTA',
          entregadoAt: o.resumenEmpaque?.fechaTransferenciaDespachos || null,
          recibidoPorNombre: o.recepcionDespachos?.recibidoPorNombre || log.despachadoPor || '',
          recibidoPorEmail: o.recepcionDespachos?.recibidoPorEmail || '',
          recibidoAt: o.recepcionDespachos?.ultimoRecibidoAt || null,
          recibidoMetodo: o.recepcionDespachos ? 'AUDITADO' : 'HISTÓRICO',
          recibidoObs: o.recepcionDespachos?.observacion || '',
          despachadoPor: log.despachadoPor || '',
          despachadoAt: o.fechaDespacho || null,
          datosLogistica: log
        };
      });

    return [...matchingPkgs, ...historicalFallbackRows];
  }, [tableRows, auditDataset.allDeliveredPackages]);

  const handleExportHistory = async (fmt) => {
    if (exportablePackageRows.length === 0 || isExporting) return;
    setIsExporting(true);
    try {
      if (fmt === 'EXCEL') {
        await exportDispatchAuditToExcel(exportablePackageRows, 'Historial_Despachos_CDI');
      } else {
        await exportDispatchAuditToPdf(
          exportablePackageRows,
          `Salidas registradas: ${tableRows.length}`
        );
      }
    } catch (err) {
      console.error('Error exportando historial de despachos:', err);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="w-full px-4 md:px-6 py-4 min-h-screen flex flex-col space-y-3 bg-[#F4F5F7] dark:bg-[#0B1120]">
      {/* Cabecera minimalista del Archivo Histórico de Despachos */}
      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0">
            <Truck size={18} />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100">
                Historial de despachos y trazabilidad
              </h2>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60">
                <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" />
                Archivo terminal
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Línea de tiempo completa desde Empaque y recepción en Despachos hasta salida al cliente.
            </p>
          </div>
        </div>

        {/* Métricas compactas + Mesa de Recepción + Selector de vista */}
        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={() => setShowDispatchReceptionModal(true)}
            className="h-8 px-3 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer transition-colors tabular-nums"
          >
            <PackageCheck size={14} />
            <span>Mesa de recepción</span>
            {auditDataset.kpis.pendingCount > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-amber-400 text-slate-950 text-[10px] font-bold">
                {auditDataset.kpis.pendingCount}
              </span>
            )}
          </button>

          <div className="flex items-center gap-3 bg-slate-50 dark:bg-slate-900 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs tabular-nums">
            <div>
              <span className="text-slate-500 dark:text-slate-400">Lotes: </span>
              <strong className="font-bold text-slate-900 dark:text-slate-100">{groupedArray.length}</strong>
            </div>
            <div className="w-px h-4 bg-slate-200 dark:bg-slate-700" />
            <div>
              <span className="text-slate-500 dark:text-slate-400">Unds: </span>
              <strong className="font-bold text-emerald-700 dark:text-emerald-400">{totalUnidades}</strong>
            </div>
          </div>

          <div className="flex items-center p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setDisplayMode('table')}
              className={`h-7 flex items-center gap-1 px-2.5 rounded-md text-xs font-medium transition-all cursor-pointer ${
                displayMode === 'table'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <Table size={13} />
              <span>Tabla</span>
            </button>
            <button
              type="button"
              onClick={() => setDisplayMode('grid')}
              className={`h-7 flex items-center gap-1 px-2.5 rounded-md text-xs font-medium transition-all cursor-pointer ${
                displayMode === 'grid'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <Grid size={13} />
              <span>Tarjetas</span>
            </button>
          </div>
        </div>
      </div>

      {/* VISTA 1: TABLA HISTÓRICA DETALLADA */}
      {displayMode === 'table' ? (
        <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col flex-1">
          {/* Barra compacta de filtros, impresión y exportación */}
          <div className="p-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2 bg-slate-50/60 dark:bg-slate-900/40">
            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
                placeholder="Pedido, producto, cliente, receptor, placa..."
                className="w-full h-8 pl-8 pr-2.5 rounded-lg text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 outline-none text-slate-800 dark:text-slate-100 focus:border-[#2E435B]"
              />
            </div>

            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              aria-label="Fecha desde"
              className="h-8 px-2 rounded-lg text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200"
            />
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              aria-label="Fecha hasta"
              className="h-8 px-2 rounded-lg text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200"
            />

            <select
              value={responsibleFilter}
              onChange={(e) => setResponsibleFilter(e.target.value)}
              aria-label="Filtrar por responsable"
              className="h-8 px-2 rounded-lg text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 max-w-[160px]"
            >
              <option value="TODOS">Todos los responsables</option>
              {responsibleOptions.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>

            <select
              value={originFilter}
              onChange={(e) => setOriginFilter(e.target.value)}
              aria-label="Filtrar por tipo de registro"
              className="h-8 px-2 rounded-lg text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 max-w-[170px]"
            >
              <option value="TODOS">Todos (Bultos QR + Históricos)</option>
              <option value="BULTO_QR">Solo Bultos QR (Empaque)</option>
              <option value="HISTORICO_PEDIDO">Solo Despachos Históricos</option>
            </select>

            <div className="flex flex-wrap items-center gap-1.5">
              <select
                value={selectedPaperPreset}
                onChange={(e) => setSelectedPaperPreset(e.target.value)}
                aria-label="Tipo de papel"
                className="h-8 px-2 rounded-lg text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                <optgroup label="Impresora térmica">
                  {LABEL_PAGE_PRESETS.filter((p) => p.category === 'termica').map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Hoja estándar (Láser)">
                  {LABEL_PAGE_PRESETS.filter((p) => p.category === 'hoja').map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </optgroup>
              </select>

              {tableRows.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => handlePrintFromHistory(tableRows, 'ETIQUETAS_DESPACHO')}
                    className="h-8 px-2.5 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-100 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <Printer size={13} /> QR ({tableRows.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePrintFromHistory(tableRows, 'REMISION_DESPACHO')}
                    className="h-8 px-2.5 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-100 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <FileText size={13} /> Remisión
                  </button>
                </>
              )}

              <button
                type="button"
                disabled={exportablePackageRows.length === 0 || isExporting}
                onClick={() => handleExportHistory('EXCEL')}
                className="h-8 px-2.5 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-100 disabled:opacity-40 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium text-xs flex items-center gap-1 cursor-pointer"
              >
                <FileSpreadsheet size={13} className="text-emerald-600" /> Excel
              </button>
              <button
                type="button"
                disabled={exportablePackageRows.length === 0 || isExporting}
                onClick={() => handleExportHistory('PDF')}
                className="h-8 px-2.5 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] disabled:opacity-40 text-white font-medium text-xs flex items-center gap-1 cursor-pointer"
              >
                <FileText size={13} /> PDF
              </button>
            </div>

            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium ml-auto tabular-nums">
              {renderedTableRows.length} de {tableRows.length} ítems
            </span>
          </div>

          {/* Contenedor con Scroll Horizontal de Tabla */}
          <div className="overflow-x-auto flex-1 custom-scrollbar">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 uppercase font-semibold text-slate-500 dark:text-slate-400 text-[11px] tracking-wide">
                  <th className="py-2.5 px-3 whitespace-nowrap">Pedido / Cliente</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Código & Producto</th>
                  <th className="py-2.5 px-3 text-center whitespace-nowrap">Cant</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Empaque / Bultos</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Recepción Despachos</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Salida / Transporte</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Guía / Remisión</th>
                  <th className="py-2.5 px-3 text-center whitespace-nowrap">Estado</th>
                  <th className="py-2.5 px-3 text-center whitespace-nowrap">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {renderedTableRows.map((o) => {
                  const log = o.datos_logistica || {};
                  const pedPkgs =
                    auditByPedidoMap.get(String(o.pedidoNum || '').trim().toUpperCase()) || [];
                  const pkgRec =
                    pedPkgs.find((p) =>
                      (p.linkedOrders || []).some((lo) => lo?.id === o.id)
                    ) || pedPkgs[0];

                  const fechaDespachoStr = o.fechaDespacho
                    ? formatAuditDateTime(o.fechaDespacho)
                    : o.fechaEntregaPrometida || 'S/F';

                  const empCode =
                    log.numeroEmpaque ||
                    o.resumenEmpaque?.numeroEmpaque ||
                    pkgRec?.numeroEmpaque ||
                    '—';
                  const remCode =
                    log.guiaRemesa ||
                    o.resumenEmpaque?.codigoRemision ||
                    pkgRec?.codigoRemision ||
                    '—';
                  const recibidoPor =
                    o.recepcionDespachos?.recibidoPorNombre ||
                    pkgRec?.recibidoPorNombre ||
                    null;
                  const recibidoFecha =
                    o.recepcionDespachos?.ultimoRecibidoAt ||
                    pkgRec?.recibidoAt ||
                    null;

                  return (
                    <tr
                      key={o.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
                      onClick={() => onSelectOrder?.(o)}
                    >
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className="font-bold text-slate-900 dark:text-slate-100 block tabular-nums">
                          #{o.pedidoNum}
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 block truncate max-w-[170px]">
                          {o.cliente || 'S/N'}
                        </span>
                      </td>

                      <td className="py-2.5 px-3">
                        <span className="font-mono font-semibold text-slate-700 dark:text-slate-300 block text-[11px] tabular-nums">
                          {o.codArticulo}
                        </span>
                        <span className="font-medium text-slate-800 dark:text-slate-100 block truncate max-w-[220px]">
                          {o.nombre}
                        </span>
                      </td>

                      <td className="py-2.5 px-3 text-center whitespace-nowrap tabular-nums">
                        <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-semibold">
                          {o.cantidad || 1}
                        </span>
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap tabular-nums">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                            {empCode}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                              pkgRec
                                ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {pkgRec ? 'Bulto QR' : 'Histórico'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {pkgRec ? `${pkgRec.entregadoPor} · ${pkgRec.codigoPaquete}` : 'Empaque / Histórico'}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap tabular-nums">
                        {recibidoPor ? (
                          <>
                            <div className="font-medium text-emerald-700 dark:text-emerald-400">
                              {recibidoPor}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {recibidoFecha ? formatAuditDateTime(recibidoFecha) : 'Auditado'}
                            </div>
                          </>
                        ) : (
                          <span className="text-[11px] text-slate-400">Salida directa</span>
                        )}
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap tabular-nums">
                        <div className="font-medium text-slate-800 dark:text-slate-100">
                          {log.empresaTransporte || log.tipoTransporte || 'No especificado'}
                          {log.placaMarca ? ` · ${log.placaMarca}` : ''}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                          <Calendar size={11} />
                          <span>{fechaDespachoStr}</span>
                          {log.nombreChofer ? ` · ${log.nombreChofer}` : ''}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap font-mono tabular-nums">
                        <span className="font-semibold text-slate-800 dark:text-slate-200 block">
                          {remCode}
                        </span>
                        {log.precintoSeguridad && (
                          <span className="text-[10px] text-slate-500 dark:text-slate-400 block">
                            Precinto: {log.precintoSeguridad}
                          </span>
                        )}
                      </td>

                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60">
                          <CheckCircle2 size={11} />
                          <span>Despachado</span>
                        </span>
                      </td>

                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handlePrintFromHistory([o], 'ETIQUETAS_DESPACHO');
                            }}
                            title="Imprimir etiqueta de despacho"
                            className="h-7 px-2 rounded-md bg-white dark:bg-slate-800 hover:bg-slate-100 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium text-[11px] flex items-center gap-1 cursor-pointer"
                          >
                            <Printer size={12} /> Etiqueta
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectGroup?.(o.pedidoNum);
                            }}
                            className="h-7 px-2 rounded-md bg-[#1E293B] hover:bg-[#0F172A] text-white font-medium text-[11px] cursor-pointer"
                          >
                            Ver lote
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}

                {tableRows.length > visibleTableRows && (
                  <tr>
                    <td colSpan={9} className="p-3 text-center">
                      <button
                        type="button"
                        onClick={() => setVisibleTableRows((prev) => prev + 30)}
                        className="h-8 px-4 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium text-xs cursor-pointer"
                      >
                        Cargar más registros ({tableRows.length - visibleTableRows} restantes)
                      </button>
                    </td>
                  </tr>
                )}

                {tableRows.length === 0 && (
                  <tr>
                    <td colSpan={9} className="p-10 text-center text-slate-500 dark:text-slate-400">
                      <Truck size={28} className="mx-auto mb-2 opacity-40" />
                      <p className="font-medium text-xs">
                        No se encontraron registros de despachos
                      </p>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* VISTA 2: CUADRÍCULA DE TARJETAS (ORDER CARDS) */
        <div className="space-y-4">
          <div
            className={`grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 ${gridColsClass} gap-4 md:gap-5 content-start`}
          >
            {paginatedGroups.map((group) => {
              const pKey = String(group.pedidoNum || 'S/N').trim();
              const allOrderProducts = ordersByPedidoMap?.get(pKey) || group.products || [];
              return (
                <OrderCard
                  key={group.pedidoNum}
                  group={group}
                  allOrderProducts={allOrderProducts}
                  viewFilter={viewFilter}
                  areaFilter={areaFilter}
                  inventoryReservations={inventoryReservations}
                  onOpenGroup={onSelectGroup}
                  onOpenMaterialsAlert={onOpenMaterialsAlert}
                />
              );
            })}
            {groupedArray.length === 0 && (
              <div className="col-span-full text-center py-20 theme-text-muted">
                <Truck size={40} className="mx-auto mb-3 opacity-30" />
                <p className="font-medium text-sm opacity-70">
                  No hay pedidos despachados en el archivo
                </p>
              </div>
            )}
          </div>

          {totalPages > 1 && (
            <div className="flex justify-center items-center gap-3 mt-6 pb-8">
              <button
                onClick={() => setCurrentPage?.((p) => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="h-8 px-3 rounded-lg font-medium text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
              >
                Anterior
              </button>
              <span className="font-medium text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                Página {currentPage} de {totalPages}
              </span>
              <button
                onClick={() => setCurrentPage?.((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="h-8 px-3 rounded-lg font-medium text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
              >
                Siguiente
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default React.memo(DispatchHistoryTable);

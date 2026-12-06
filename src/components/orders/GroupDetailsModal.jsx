import React, { useState, useEffect, useMemo } from 'react';
import { Search, MapPin, Clock, Camera, ImageIcon, Mic, MicOff, History, ChevronUp, ChevronDown, UserCheck, ArrowRightLeft, MessageSquare, Download, AlertCircle, CheckCircle, Package, FileText, CheckSquare, Square, Zap, Truck, Printer, Copy, QrCode } from 'lucide-react';
import { useAppContext } from '../../context/AppContext';
import { useAppStore } from '../../store/useAppStore';
import { CONFIG_PROCESOS, AREAS_RECEPCION } from '../../utils/constants';
import { printDispatchLabelsOrSheet, copyBlueprintQrToClipboard, downloadBlueprintQrPng } from '../../utils/colorQrHelper';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { matchesFlexibleSearch } from '../../utils/searchFilter';

const GroupDetailsModal = ({ activeGroupObj, handleImageUpload, addShiftNote, toggleMic, isListening, activeDictationTarget }) => {
  const [currentPage, setCurrentPage] = React.useState(1);
  const { orders, inventoryReservations, setActiveAlertMaterials, setShowMaterialsAlertModal, setShowDashboardModal, setSelectedGroupPedido, setSelectedOrder, selectedBulkOrders, setSelectedBulkOrders, setShowBulkModal, tempOperario, setTempOperario, tempShiftActivity, setTempShiftActivity, shiftNoteText, setShiftNoteText, tempPhoto, setTempPhoto, areaFilter, openDispatchModal } = useAppContext();
  const itemSearchTerm = useAppStore(state => state.itemSearchTerm);
  const setItemSearchTerm = useAppStore(state => state.setItemSearchTerm);

  const [localItemSearch, setLocalItemSearch] = useState(itemSearchTerm || '');
  const debouncedItemSearch = useDebouncedValue(localItemSearch, 250);

  useEffect(() => {
    setLocalItemSearch(itemSearchTerm || '');
  }, [itemSearchTerm]);

  useEffect(() => {
    if (debouncedItemSearch !== (itemSearchTerm || '')) {
      setItemSearchTerm(debouncedItemSearch);
    }
  }, [debouncedItemSearch, itemSearchTerm, setItemSearchTerm]);

  useEffect(() => {
    setCurrentPage(1);
  }, [activeGroupObj?.pedidoNum, debouncedItemSearch]);

  // Pre-indexar por codArticulo dentro del pedido para evitar O(N*M) dentro del paginado
  const familyDoneByCodMap = useMemo(() => {
    const map = new Map();
    if (!activeGroupObj?.pedidoNum || !Array.isArray(orders)) return map;
    const pedNum = activeGroupObj.pedidoNum;
    orders.forEach((o) => {
      if (!o || o.pedidoNum !== pedNum) return;
      const code = String(o.codArticulo || '');
      const done =
        o.areaActual === 'Despachos' ||
        o.isTerminado ||
        o.estadoInterno === 'DESPACHADO' ||
        o.estado === 'ENTREGADO';
      if (!map.has(code)) map.set(code, done);
      else if (!done) map.set(code, false);
    });
    return map;
  }, [orders, activeGroupObj?.pedidoNum]);

  const filteredProducts = useMemo(() => {
      if (!activeGroupObj || !activeGroupObj.products) return [];
      
      let prods = activeGroupObj.products;
      if (areaFilter === 'Todas' || areaFilter === 'Administrador / Todos') {
          const grouped = {};
          prods.forEach(p => {
              const key = p.master_id || p.id;
              if (!grouped[key]) {
                  grouped[key] = { ...p, activeAreas: [p.areaActual] };
              } else {
                  if (!grouped[key].activeAreas.includes(p.areaActual)) {
                      grouped[key].activeAreas.push(p.areaActual);
                  }
                  if (p.isTerminado) {
                      grouped[key].isTerminado = true;
                  }
              }
          });
          prods = Object.values(grouped);
      }

      if (!debouncedItemSearch.trim()) return prods;
      return prods.filter(p =>
          matchesFlexibleSearch(debouncedItemSearch, [
              p.codArticulo,
              p.nombre,
              p.areaActual,
              p.estadoInterno,
              p.categoria,
              p.programador
          ])
      );
  }, [activeGroupObj, debouncedItemSearch, areaFilter]);

  const sortedProducts = useMemo(() => {
      return [...filteredProducts].sort((a, b) => {
          const aPartial = a.historial && a.historial.some(h => h.accion && h.accion.toUpperCase().includes("PARCIAL"));
          const bPartial = b.historial && b.historial.some(h => h.accion && h.accion.toUpperCase().includes("PARCIAL"));
          
          if (aPartial && !bPartial) return -1;
          if (!aPartial && bPartial) return 1;
          
          const codeA = String(a.codArticulo || "");
          const codeB = String(b.codArticulo || "");
          return codeA.localeCompare(codeB, undefined, { numeric: true });
      });
  }, [filteredProducts]);

  if (!activeGroupObj) return null;

  const itemsPerPage = 24;
  const totalPages = Math.ceil(sortedProducts.length / itemsPerPage) || 1;
  const paginatedProducts = sortedProducts.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const toggleSelection = (e, p) => {
      e.stopPropagation();
      setSelectedBulkOrders(prev => {
          const isSelected = prev.some(o => o.id === p.id);
          if (isSelected) return prev.filter(o => o.id !== p.id);
          return [...prev, p];
      });
  };

  const selectAll = () => {
      if (selectedBulkOrders.length === filteredProducts.length && filteredProducts.length > 0) {
          setSelectedBulkOrders([]);
      } else {
          setSelectedBulkOrders([...filteredProducts]);
      }
  };

  return (
        <div className="fixed inset-0 bg-black/80  z-[90] flex items-center justify-center p-2 sm:p-4">
          <div className="w-full max-w-[95vw] theme-bg-main h-[90vh] sm:h-[95vh] rounded-[2rem] flex flex-col border theme-border shadow-2xl overflow-hidden animate-in zoom-in duration-300">
            <div className="p-5 theme-bg-header border-b theme-border flex justify-between items-center shrink-0">
              <div className="flex-1 min-w-0 pr-4">
                 <h2 className="text-xl font-black theme-text-main truncate flex items-center gap-2">ORDEN: {activeGroupObj.pedidoNum} <span className="text-sm bg-[var(--color-primary)]/10 px-2 py-0.5 rounded-lg theme-text-main font-bold tracking-widest border border-[var(--color-primary)]/20">({activeGroupObj.products.length} ÍTEMS)</span></h2>
                 <p className={`text-base lg:text-lg font-bold uppercase truncate mt-1 ${!activeGroupObj.cliente?.trim() ? 'text-orange-800 dark:text-orange-500' : 'theme-text-muted'}`}>{activeGroupObj.cliente?.trim() || 'CLIENTE NO REGISTRADO'}</p>
              </div>
              
              {selectedBulkOrders.length > 0 && (
                  <>
                    {selectedBulkOrders.some(o => o.areaActual === 'Despachos' && o.estadoInterno !== 'DESPACHADO' && !o.isTerminado) && (
                      <button 
                        type="button" 
                        onClick={() => openDispatchModal(selectedBulkOrders.filter(o => o.areaActual === 'Despachos' && o.estadoInterno !== 'DESPACHADO'))} 
                        className="px-4 py-2.5 bg-purple-600 hover:bg-purple-700 text-white rounded-xl transition-all text-sm md:text-base font-black mr-2 shadow-lg shadow-purple-600/30 flex items-center gap-2 border border-white/20 active:scale-95 cursor-pointer"
                      >
                        <Truck size={"1.2em"} /> DAR SALIDA ({selectedBulkOrders.filter(o => o.areaActual === 'Despachos' && o.estadoInterno !== 'DESPACHADO').length})
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        printDispatchLabelsOrSheet(
                          {
                            order_no: activeGroupObj.pedidoNum,
                            client_name: activeGroupObj.cliente || 'CLIENTE CDI',
                            items: selectedBulkOrders.map((o) => ({
                              order_no: o.pedidoNum,
                              item_code: o.codArticulo || 'S/C',
                              part_description: o.nombre || 'PIEZA',
                              quantity: Number(o.cantidad || 1),
                              area: o.areaActual || 'DESPACHOS'
                            }))
                          },
                          { dispatchMode: 'ETIQUETAS_DESPACHO', presetId: '100x80', orientation: 'landscape' }
                        )
                      }
                      className="px-3.5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl transition-all text-xs md:text-sm font-black mr-2 shadow-lg flex items-center gap-1.5 border border-white/20 cursor-pointer"
                      title="Imprimir Etiquetas QR de los ítems seleccionados (100×80 Térmica o Hoja Carta)"
                    >
                      <Printer size={"1.1em"} /> ETIQUETAS ({selectedBulkOrders.length})
                    </button>
                    <button type="button" onClick={() => setShowBulkModal(true)} className="px-4 py-2.5 bg-[var(--color-primary)] text-[var(--color-surface)] rounded-xl hover:brightness-110 transition-colors text-sm md:text-base font-black mr-3 shadow-lg shadow-[var(--color-primary)]/30 animate-in zoom-in flex items-center gap-2 border border-white/20">
                        <Zap size={"1.2em"} /> ACCIÓN MASIVA ({selectedBulkOrders.length})
                    </button>
                  </>
              )}

              <button type="button" onClick={() => { setSelectedGroupPedido(null); setShowDashboardModal(true); }} className="px-3 py-2 bg-[var(--color-primary)]/10 rounded-xl hover:bg-[var(--color-primary)]/20 transition-colors theme-text-main text-sm font-bold mr-2">⬅ Panel IA</button>
              <button type="button" onClick={() => setSelectedGroupPedido(null)} className="p-2.5 bg-black/10 rounded-xl hover:bg-black/20 transition-colors theme-text-main shrink-0">✕</button>
            </div>

            <div className="p-4 border-b theme-border bg-black/5 shrink-0 flex items-center gap-3">
                <button type="button" onClick={selectAll} className="p-3 bg-[var(--color-primary)]/10 theme-text-main rounded-xl hover:bg-[var(--color-primary)]/20 transition-colors shrink-0 border border-[var(--color-primary)]/20 flex items-center justify-center" title="Seleccionar/Deseleccionar Todos">
                   {selectedBulkOrders.length === filteredProducts.length && filteredProducts.length > 0 ? <CheckSquare size={"1.2em"} /> : <Square size={"1.2em"} />}
                </button>
                <div className="relative flex-1">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 theme-text-muted" size={"1.2em"} />
                    <input 
                        type="text" 
                        placeholder="🔍 Filtrar artículo o producto (Ej: 1234)..." 
                        className="w-full pl-9 pr-4 py-3 rounded-xl theme-bg-card font-bold text-base lg:text-lg outline-none border theme-border focus:ring-2 focus:ring-[var(--color-primary)] text-current"
                        value={localItemSearch} 
                        onChange={(e) => setLocalItemSearch(e.target.value)} 
                    />
                </div>
            </div>

            <div className="p-4 sm:p-6 overflow-y-auto flex-1 flex flex-col custom-scrollbar">
              <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
                {paginatedProducts.map(p => {
                  const allFinishedOrDespacho = familyDoneByCodMap.get(String(p.codArticulo || '')) === true;
                  
                  const transferEvents = (p.historial || []).filter(h => h.accion && (h.accion.toUpperCase().includes("ENTREGA") || h.accion.toUpperCase().includes("BIFURCACIÓN")));
                  const lastTransfer = transferEvents.length > 0 ? transferEvents[transferEvents.length - 1] : null;
                  const isPartial = lastTransfer && lastTransfer.accion.toUpperCase().includes("PARCIAL") && !p.isTerminado && p.estadoInterno !== 'DESPACHADO' && p.estado !== 'ENTREGADO' && p.areaActual !== 'Despachos' && !allFinishedOrDespacho;
                  const lastPartial = isPartial ? lastTransfer : null;

                  
                  const enProceso = p.bitacoraTurnos && p.bitacoraTurnos.length > 0;
                  const isSemaforoTerminado = p.isTerminado;
                  const isSemaforoEnProceso = !isSemaforoTerminado && enProceso;
                  const isSemaforoEnEspera = !isSemaforoTerminado && !enProceso;

                  // NIVEL 1: Evaluación Individual de Materias Primas por Producto (codpt === codArticulo o nombre)
                  const prodMatInfo = inventoryReservations && typeof inventoryReservations.getProductMaterials === 'function'
                    ? inventoryReservations.getProductMaterials(p.pedidoNum, p.codArticulo || p.codigo_item, p.nombre || p.descripcion)
                    : null;

                  return (
                  <div key={p.id} onClick={() => setSelectedOrder(p)} className="p-4 rounded-2xl cursor-pointer transition-all active:scale-95 relative flex flex-col justify-between shadow-md hover:-translate-y-1"
                  style={{
                    borderWidth: '4px',
                    borderStyle: 'solid',
                    borderColor: selectedBulkOrders.some(o => o.id === p.id) ? '#3b82f6' : (isSemaforoTerminado ? '#22c55e' : (isSemaforoEnProceso ? '#eab308' : '#ef4444')),
                    backgroundColor: selectedBulkOrders.some(o => o.id === p.id) ? 'rgba(59,130,246,0.05)' : (isSemaforoTerminado ? 'rgba(34,197,94,0.08)' : (isSemaforoEnProceso ? 'rgba(234,179,8,0.08)' : 'rgba(239,68,68,0.05)')),
                    boxShadow: selectedBulkOrders.some(o => o.id === p.id) ? '0 0 15px rgba(59,130,246,0.3)' : (isSemaforoTerminado ? '0 0 15px rgba(34,197,94,0.3)' : (isSemaforoEnProceso ? '0 0 15px rgba(234,179,8,0.3)' : '0 0 15px rgba(239,68,68,0.2)'))
                  }}>
                    
                    <div>
                        <button type="button" className="absolute top-3 right-3 p-1 rounded-md hover:bg-black/10 transition-colors" onClick={(e) => toggleSelection(e, p)}>
                            {selectedBulkOrders.some(o => o.id === p.id) ? <CheckSquare className="theme-text-main" size={"1.4em"} /> : <Square className="theme-text-main/30" size={"1.4em"} />}
                        </button>

                        <div className="flex justify-start items-center mb-2 pr-8">
                           {p.cantidad && (
                             <span className="text-base bg-orange-500/20 text-orange-800 dark:text-orange-500 px-2 py-1 rounded border border-orange-500/30 font-black truncate flex items-center gap-1">
                               <Package size={"1.1em"} /> CANT: {p.cantidad}
                             </span>
                           )}
                        </div>
                        <div className="mb-2">
                           <span title={p.codArticulo} className="inline-block max-w-full text-base lg:text-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 px-2 py-1 rounded border border-blue-500/30 font-black truncate">CÓD: {p.codArticulo}</span>
                        </div>
                        <h4 className="font-black text-base lg:text-lg uppercase leading-tight theme-text-main">{p.nombre}</h4>

                        {/* BADGE NIVEL 1: ESTADO DE MATERIAS PRIMAS POR PRODUCTO (codpt) */}
                        {prodMatInfo && prodMatInfo.status !== 'SIN_REQUERIMIENTOS' && p.estadoInterno !== 'DESPACHADO' && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveAlertMaterials(prodMatInfo.materials);
                              setShowMaterialsAlertModal(true);
                            }}
                            className={`mt-2.5 w-full text-left px-2.5 py-2 rounded-xl font-black text-xs uppercase flex flex-col gap-1 border shadow-sm transition-all cursor-pointer ${
                              prodMatInfo.status === 'SIN_STOCK'
                                ? 'bg-red-500/20 text-red-900 dark:text-red-300 border-red-500/50 hover:bg-red-500/30'
                                : prodMatInfo.status === 'PENDIENTE_ENTREGA'
                                ? 'bg-amber-500/20 text-amber-900 dark:text-amber-300 border-amber-500/50 hover:bg-amber-500/30'
                                : 'bg-emerald-500/15 text-emerald-900 dark:text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/25'
                            }`}
                            title="Ver desglose de materias primas de este producto"
                          >
                            <div className="w-full flex items-center justify-between gap-1.5">
                              <span className="truncate flex items-center gap-1">
                                {prodMatInfo.status === 'SIN_STOCK' && '🚨 SIN STOCK EN ALMACÉN'}
                                {prodMatInfo.status === 'PENDIENTE_ENTREGA' && '⚠️ PENDIENTE ENTREGA ALMACÉN'}
                                {prodMatInfo.status === 'COMPLETO' && '✅ INSUMOS COMPLETOS'}
                              </span>
                              <ChevronDown size={14} className="shrink-0" />
                            </div>
                            {prodMatInfo.faltantes && prodMatInfo.faltantes.length > 0 && (
                              <div className="w-full pt-1 border-t border-current/20 text-[11px] font-bold leading-snug break-words">
                                <span>
                                  INSUMO: {prodMatInfo.faltantes[0].referencia || prodMatInfo.faltantes[0].descripcion || prodMatInfo.faltantes[0].idreferencia}
                                </span>
                                {prodMatInfo.faltantes[0].numero_rq && prodMatInfo.faltantes[0].numero_rq !== 'S/N' && (
                                  <span className="ml-1.5 font-mono underline">
                                    (RQ: {prodMatInfo.faltantes[0].numero_rq})
                                  </span>
                                )}
                                {prodMatInfo.faltantes.length > 1 && (
                                  <span className="ml-1 opacity-90">
                                    +{prodMatInfo.faltantes.length - 1} más
                                  </span>
                                )}
                              </div>
                            )}
                          </button>
                        )}
                    </div>

                    <div className="mt-4 p-2 bg-[var(--color-base)] rounded-xl border border-[var(--color-border)] flex flex-col gap-1.5">
                      <p className="text-base lg:text-lg font-black theme-text-main uppercase flex items-center gap-1 truncate" title={p.activeAreas && p.activeAreas.length > 1 ? `ÁREAS ACTUALES: ${p.activeAreas.join(', ')}` : p.areaActual}>
                          <MapPin size={"1.2em"} className="shrink-0"/> 
                          {p.activeAreas && p.activeAreas.length > 1 ? `ÁREAS: ${p.activeAreas.join(', ')}` : `ÁREA: ${p.areaActual}`}
                      </p>
                      
                      {!isSemaforoTerminado && isPartial && lastPartial && (
                        <div 
                            style={{ backgroundColor: '#ffedd5', borderColor: '#c2410c' }}
                            className="border-2 rounded-md px-2.5 py-1.5 flex flex-col gap-0.5 shadow-sm"
                        >
                            <span 
                                style={{ color: '#7c2d12' }}
                                className="text-sm md:text-base font-black uppercase flex items-center gap-1.5"
                            >
                                <Package size="1.2em" style={{ color: '#c2410c' }} /> ENTREGA PARCIAL
                            </span>
                            <span 
                                style={{ color: '#9a3412' }}
                                className="text-sm md:text-base font-bold uppercase truncate"
                            >
                                De: {lastPartial.entrega || 'Sección Anterior'}
                            </span>
                        </div>
                      )}

                      {p.asignado_a && p.asignado_a.length > 0 && (
                          <div className="flex items-center gap-1 text-sm md:text-base font-black text-indigo-600 dark:text-indigo-400 uppercase bg-indigo-500/10 px-2 py-1 rounded-md border border-indigo-500/20 w-fit">
                            <UserCheck size="1.2em" /> {Array.isArray(p.asignado_a) ? p.asignado_a.join(', ') : p.asignado_a}
                          </div>
                      )}
                      {/* DIRECTIVA 4: ACTUALIZACIÓN DE ETIQUETAS VISUALES EN CARDS */}
                      {p.estadoInterno === 'DESPACHADO' || (p.areaActual === 'Despachos' && p.isTerminado) ? (
                        <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-700 dark:text-emerald-400 font-black text-sm md:text-base uppercase w-fit shadow-sm">
                          <CheckCircle size="1.2em" className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                          <span>DESPACHADO</span>
                        </div>
                      ) : p.areaActual === 'Despachos' ? (
                        <div className="flex flex-col gap-2 w-full mt-1">
                          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-purple-500/15 border border-purple-500/40 text-purple-800 dark:text-purple-300 font-black text-xs uppercase w-fit shadow-sm">
                            <Clock size="1.1em" className="text-purple-600 dark:text-purple-400 shrink-0" />
                            <span>EN ESPERA EN DESPACHOS</span>
                          </div>
                          <button 
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openDispatchModal(p);
                            }}
                            className="w-full py-2.5 px-3 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-black text-xs md:text-sm uppercase tracking-wider flex items-center justify-center gap-2 shadow-md shadow-purple-600/30 transition-all hover:scale-[1.02] active:scale-95 cursor-pointer"
                            title="Registrar salida de planta para este producto"
                          >
                            <Truck size={15} /> Dar Salida
                          </button>
                        </div>
                      ) : (
                        <p className="text-base lg:text-lg font-black theme-text-muted uppercase flex items-center gap-1 mt-0.5 truncate"><Clock size={"1.2em"} className="shrink-0"/> {p.activeAreas && p.activeAreas.length > 1 ? 'MÚLTIPLES ESTADOS' : (p.estadoInterno || 'EN ESPERA')}</p>
                      )}

                      {/* Información de Logística si existe */}
                      {p.datos_logistica && (
                        <div className="mt-1 p-2 bg-purple-50 dark:bg-purple-950/30 rounded-lg text-xs font-bold border border-purple-200 dark:border-purple-800 space-y-0.5 text-purple-900 dark:text-purple-200">
                          <div className="flex items-center gap-1 font-black">
                            <Truck size={13} className="shrink-0 text-purple-600 dark:text-purple-400" />
                            <span>{p.datos_logistica.tipoTransporte || 'Transporte'}{p.datos_logistica.empresaTransporte ? ` - ${p.datos_logistica.empresaTransporte}` : ''}</span>
                          </div>
                          {p.datos_logistica.nombreChofer && (
                            <div className="text-[11px] opacity-90 pl-4">
                              Chofer: <span className="font-black">{p.datos_logistica.nombreChofer}</span> {p.datos_logistica.placaMarca ? `(${p.datos_logistica.placaMarca})` : ''}
                            </div>
                          )}
                          {p.datos_logistica.guiaRemesa && (
                            <div className="text-[11px] opacity-90 pl-4">
                              Guía: <span className="font-mono font-black">{p.datos_logistica.guiaRemesa}</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Botones de Estampilla QR para Plano SolidWorks (.SLDDRW) y Ver Planos */}
                    <div className="mt-3 space-y-1.5" onClick={(e) => e.stopPropagation()}>
                        <div className="grid grid-cols-3 gap-1.5">
                          <button
                            type="button"
                            onClick={async (e) => {
                              e.stopPropagation();
                              try {
                                await copyBlueprintQrToClipboard(p);
                              } catch (err) {
                                alert(err.message || 'No se pudo copiar la estampilla QR.');
                              }
                            }}
                            className="col-span-2 bg-indigo-600 hover:bg-indigo-500 text-white py-2 px-2 rounded-xl flex items-center justify-center gap-1.5 font-black text-[11px] uppercase shadow-sm active:scale-95 transition-all cursor-pointer"
                            title="Copiar estampilla QR horizontal (220×96 px) al portapapeles para pegar con Ctrl+V en SolidWorks (.SLDDRW)"
                          >
                            <Copy size={13} className="shrink-0" />
                            <span className="truncate">Copiar QR para Plano (SolidWorks)</span>
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              downloadBlueprintQrPng(p);
                            }}
                            className="col-span-1 bg-slate-800 hover:bg-slate-700 text-white py-2 px-2 rounded-xl flex items-center justify-center gap-1 font-black text-[11px] uppercase shadow-sm active:scale-95 transition-all cursor-pointer"
                            title="Descargar PNG en alta resolución (440×192 px)"
                          >
                            <Download size={13} className="shrink-0" />
                            <span className="truncate">PNG</span>
                          </button>
                        </div>

                        <button 
                            type="button" 
                            onClick={(e) => { 
                                e.stopPropagation(); 
                                alert(`Próximamente: Se abrirán los planos (PDF) para el producto ${p.codArticulo} vinculados a ReviSoft.`); 
                            }} 
                            className="w-full bg-[var(--color-primary)]/10 theme-text-main hover:bg-[var(--color-primary)]/20 py-2 rounded-xl flex items-center justify-center gap-2 font-black text-sm md:text-base uppercase transition-colors"
                        >
                            <FileText size={"1.2em"} /> Ver Planos
                        </button>
                    </div>
                  </div>
                )})}
              </div>
              
              {totalPages > 1 && (
                <div className="mt-6 flex justify-center items-center gap-4 pb-4">
                  <button 
                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    className="px-6 py-3 border theme-border theme-bg-card theme-text-main font-black uppercase text-base lg:text-lg rounded-xl disabled:opacity-50 hover:bg-[var(--color-primary)] hover:text-[var(--color-surface)] transition-colors active:scale-95 shadow-sm"
                  >
                    Anterior
                  </button>
                  <span className="font-bold text-base lg:text-lg theme-text-main px-2">
                    Página {currentPage} de {totalPages}
                  </span>
                  <button 
                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                    className="px-6 py-3 border theme-border theme-bg-card theme-text-main font-black uppercase text-base lg:text-lg rounded-xl disabled:opacity-50 hover:bg-[var(--color-primary)] hover:text-[var(--color-surface)] transition-colors active:scale-95 shadow-sm"
                  >
                    Siguiente
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
  );
};

export default GroupDetailsModal;

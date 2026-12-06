import React, { useState, useEffect } from 'react';
import { 
  History, ChevronUp, ChevronDown, Mic, MicOff, Camera, 
  ImageIcon, MessageSquare, UserCheck, ArrowRightLeft, AlertCircle, Package, FileText, Layers, Truck, CheckCircle2, Copy, Download, QrCode, Play, ShieldCheck
} from 'lucide-react';
import { useAppContext } from '../../context/AppContext';
import { CONFIG_PROCESOS, AREAS_ADMIN, AREAS_PRIMARIAS, AREAS_SECUNDARIAS, AREAS_FINALES, ROUTING_MAP, PERSONAL_DISENO, PERSONAL_CNC, AREAS_PLANTA, AREAS } from '../../utils/constants';
import { SolidWorksStampPreview, copyBlueprintQrToClipboard, downloadBlueprintQrPng } from '../../utils/colorQrHelper';
import { safeOpenEvidenceUrl } from '../../utils/inputSecurity';

const OrderDetailsModal = ({
  handleImageUpload,
  addShiftNote,
  addQualityNote,
  updateTransfer,
  shareToWhatsApp,
  toggleMic,
  isListening,
  activeDictationTarget
}) => {
  const {
    selectedOrder, setSelectedOrder,
    openSection, setOpenSection,
    tempOperario, setTempOperario,
    tempShiftActivity, setTempShiftActivity,
    shiftNoteText, setShiftNoteText,
    tempPhoto, setTempPhoto,
    showHistoryPlanta, setShowHistoryPlanta,
    calidadState, setCalidadState,
    calidadInspector, setCalidadInspector,
    calidadNota, setCalidadNota,
    calidadPhoto, setCalidadPhoto,
    showHistoryCalidad, setShowHistoryCalidad,
    tempTransferAreas, setTempTransferAreas,
    tempAssignedPersonnel, setTempAssignedPersonnel,
    tempTransferDate, setTempTransferDate,
    transferNota, setTransferNota,
    transferPhoto, setTransferPhoto,
    tempIsPartial, setTempIsPartial,
    showHistoryEntrega, setShowHistoryEntrega,
    supervisorProfile,
    areaFilter, setAreaFilter,
    orders,
    setOrders,
    syncOrderToSupabase,
    openDispatchModal,
    inventoryReservations,
    setActiveAlertMaterials,
    setShowMaterialsAlertModal,
    setShowReceptionModal,
    setScannedQrTarget
  } = useAppContext();

  const [isTerminadoLocal, setIsTerminadoLocal] = useState(selectedOrder?.isTerminado || false);
  const [tempPartialQty, setTempPartialQty] = useState(0);
  const [isSubmittingTransfer, setIsSubmittingTransfer] = useState(false);
  const [expandedResumenArea, setExpandedResumenArea] = useState(null);

  // Estado del Formulario Logístico para Despachos
  const [datosLogistica, setDatosLogistica] = useState({
    tipoTransporte: 'Propio',
    empresaTransporte: '',
    nombreChofer: '',
    cedulaChofer: '',
    placaMarca: '',
    precintoSeguridad: '',
    guiaRemesa: ''
  });
  
  useEffect(() => {
    setIsTerminadoLocal(selectedOrder?.isTerminado || false);
    if (!tempTransferDate) {
      const today = new Date().toISOString().split('T')[0];
      setTempTransferDate(today);
    }
  }, [selectedOrder?.id]);

  if (!selectedOrder) return null;

  const prodMatInfo = inventoryReservations && typeof inventoryReservations.getProductMaterials === 'function'
    ? inventoryReservations.getProductMaterials(selectedOrder.pedidoNum, selectedOrder.codArticulo || selectedOrder.codigo_item, selectedOrder.nombre || selectedOrder.descripcion)
    : null;

  const rootId = selectedOrder?.master_id || selectedOrder?.id;
  const familyOrders = (orders || []).filter(o => o && (o.id === rootId || o.master_id === rootId));
  if (familyOrders.length === 0) familyOrders.push(selectedOrder);

  const unifiedHistorial = familyOrders.flatMap(o => o?.historial || []).filter(Boolean).sort((a,b) => new Date(b?.fecha || 0) - new Date(a?.fecha || 0));
  const unifiedBitacoraTurnos = familyOrders.flatMap(o => o?.bitacoraTurnos || []).filter(Boolean).sort((a,b) => new Date(b?.fecha || 0) - new Date(a?.fecha || 0));
  const unifiedBitacoraCalidad = familyOrders.flatMap(o => o?.bitacoraCalidad || []).filter(Boolean).sort((a,b) => new Date(b?.fecha || 0) - new Date(a?.fecha || 0));

  // Compute all unique areas this product family has visited
  const detectedAreas = (() => {
    const areaSet = new Set();
    familyOrders.forEach(o => {
      if (o?.areaActual) areaSet.add(o.areaActual);
    });

    const knownAreaList = ['Diseño', 'Programación', 'Corte CNC', ...AREAS_PLANTA];
    unifiedHistorial.forEach(h => {
      const accion = String(h?.accion || '');
      knownAreaList.forEach(areaName => {
        if (accion.toUpperCase().includes(areaName.toUpperCase())) {
          areaSet.add(areaName);
        }
      });
    });

    unifiedBitacoraTurnos.forEach(n => { if (n?.area) areaSet.add(n.area); });
    unifiedBitacoraCalidad.forEach(n => { if (n?.area) areaSet.add(n.area); });

    return Array.from(areaSet).sort((a, b) => {
      const idxA = knownAreaList.indexOf(a);
      const idxB = knownAreaList.indexOf(b);
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return a.localeCompare(b);
    });
  })();

  return (
      
        <div className="fixed inset-0 bg-slate-900/75 z-[100] flex items-center justify-end p-0 sm:p-2">
          <div className="bg-white dark:bg-[#111827] w-full h-full sm:h-[95vh] max-w-[680px] sm:w-[600px] md:w-[660px] sm:rounded-2xl overflow-hidden flex flex-col shadow-xl border border-slate-200 dark:border-slate-800 animate-in slide-in-from-right duration-300">
            <div className="px-5 py-4 bg-[#1E293B] text-white border-b border-[#D4AF37]/30 flex justify-between items-center shrink-0">
              <div className="flex items-center gap-3.5 min-w-0 pr-4">
                <img
                  src="/cdi-logo.png"
                  alt="CDI Exhibiciones"
                  width="400"
                  height="332"
                  className="h-10 w-auto object-contain drop-shadow-sm shrink-0"
                />
                <div className="flex flex-col truncate">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-sm sm:text-base font-bold uppercase tabular-nums truncate text-white">
                      PED: {selectedOrder.pedidoNum}
                    </h2>
                    {selectedOrder.codArticulo && (
                      <span className="text-xs bg-slate-800 text-[#D4AF37] px-2 py-0.5 rounded-md border border-[#D4AF37]/30 font-mono tabular-nums font-bold truncate">
                        CÓD: {selectedOrder.codArticulo}
                      </span>
                    )}
                    {selectedOrder.cantidad && (
                      <span className="text-xs bg-[#FFFBEB] text-[#92400E] px-2 py-0.5 rounded-full border border-[#FDE68A] font-bold tabular-nums truncate flex items-center gap-1">
                        <Package size={13} /> CANT: {selectedOrder.cantidad}
                      </span>
                    )}
                    {selectedOrder.estadoInterno === 'DESPACHADO' ? (
                      <span className="text-xs bg-[#ECFDF5] text-[#065F46] px-2.5 py-0.5 rounded-full border border-[#A7F3D0] font-bold truncate flex items-center gap-1">
                        <CheckCircle2 size={13} /> DESPACHADO
                      </span>
                    ) : selectedOrder.areaActual === 'Despachos' && (
                      <span className="text-xs bg-slate-800 text-slate-200 px-2.5 py-0.5 rounded-full border border-slate-700 font-bold truncate flex items-center gap-1">
                        <Truck size={13} /> EN ESPERA EN DESPACHOS
                      </span>
                    )}
                  </div>
                  <p className="text-sm sm:text-base font-semibold uppercase truncate text-slate-200 mt-0.5">
                    {selectedOrder.nombre}
                  </p>
                  {selectedOrder.asignado_a && selectedOrder.asignado_a.length > 0 && (
                    <span className="text-xs bg-[#2E435B] text-slate-100 px-2.5 py-0.5 rounded-md border border-slate-600 font-semibold truncate flex items-center gap-1 mt-1.5 w-fit">
                      <UserCheck size={13} /> ASIGNADO A: {Array.isArray(selectedOrder.asignado_a) ? selectedOrder.asignado_a.join(', ') : selectedOrder.asignado_a}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedOrder(null)}
                className="p-2 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white rounded-lg transition-colors shrink-0"
              >
                ✕
              </button>
            </div>
            
            <div className="flex-1 overflow-y-auto p-4 space-y-3 custom-scrollbar bg-[#F4F5F7] dark:bg-[#0B1120]">

              {/* TRANSFERENCIA EN TRÁNSITO DETECTADA */}
              {selectedOrder.transferenciaPendiente && (
                <div className="p-3.5 rounded-xl bg-[#FFFBEB] dark:bg-amber-950/30 border border-[#FDE68A] dark:border-amber-800/70 shadow-xs space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs font-bold uppercase text-[#92400E] dark:text-amber-200">
                      🔄 Transferencia en Tránsito Hacia: {selectedOrder.transferenciaPendiente.haciaArea}
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 text-[#92400E] border border-[#FDE68A] text-[10px] font-bold uppercase shrink-0">
                      Pendiente
                    </span>
                  </div>
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Enviado desde {selectedOrder.areaActual} por {selectedOrder.transferenciaPendiente.entregadoPor || 'Planta'}.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      const targetArea = selectedOrder.transferenciaPendiente?.haciaArea;
                      if (
                        supervisorProfile?.area === 'Administrador / Todos' &&
                        targetArea &&
                        areaFilter !== 'Todas' &&
                        areaFilter !== 'Administrador / Todos' &&
                        areaFilter !== targetArea
                      ) {
                        setAreaFilter(targetArea);
                      }
                      setScannedQrTarget({
                        type: 'RECEPCION_QR',
                        orderId: selectedOrder.id,
                        pedidoNum: selectedOrder.pedidoNum,
                        codArticulo: selectedOrder.codArticulo
                      });
                      setSelectedOrder(null);
                      setShowReceptionModal(true);
                    }}
                    className="w-full py-2.5 px-3 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] text-white font-semibold text-xs uppercase flex items-center justify-center gap-2 shadow-xs cursor-pointer transition-all"
                  >
                    <CheckCircle2 size={16} />
                    <span>Aceptar / Rechazar Transferencia en Recepciones</span>
                  </button>
                </div>
              )}

              {/* MENÚ RÁPIDO DE ACCIONES DEL PRODUCTO */}
              <div className="p-3.5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 shadow-xs space-y-2.5">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Menú de Acciones del Producto:
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setOpenSection('planta')}
                    className={`p-2.5 rounded-lg font-semibold text-xs uppercase flex flex-col items-center justify-center gap-1 border transition-all cursor-pointer text-center ${
                      openSection === 'planta'
                        ? 'bg-[#1E293B] text-white border-[#1E293B] shadow-xs'
                        : 'bg-slate-50 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <Play size={15} />
                    <span>Avance Planta</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setOpenSection('entrega')}
                    className={`p-2.5 rounded-lg font-semibold text-xs uppercase flex flex-col items-center justify-center gap-1 border transition-all cursor-pointer text-center ${
                      openSection === 'entrega'
                        ? 'bg-[#1E293B] text-white border-[#1E293B] shadow-xs'
                        : 'bg-slate-50 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <ArrowRightLeft size={15} />
                    <span>Transferir Área</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setOpenSection('calidad')}
                    className={`p-2.5 rounded-lg font-semibold text-xs uppercase flex flex-col items-center justify-center gap-1 border transition-all cursor-pointer text-center ${
                      openSection === 'calidad'
                        ? 'bg-[#1E293B] text-white border-[#1E293B] shadow-xs'
                        : 'bg-slate-50 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <ShieldCheck size={15} />
                    <span>Calidad (QC)</span>
                  </button>
                </div>
              </div>

              {/* Botón Ver Planos */}
              <button 
                  type="button" 
                  onClick={() => alert(`Próximamente: Se abrirán los planos (PDF) para el producto ${selectedOrder.codArticulo} vinculados a ReviSoft.`)} 
                  className="w-full bg-white dark:bg-[#111827] text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 py-2.5 rounded-xl flex items-center justify-center gap-2 font-semibold text-xs sm:text-sm uppercase transition-colors shadow-2xs border border-slate-300 dark:border-slate-700"
              >
                  <FileText size={16} /> Ver Planos del Producto
              </button>

              {/* TARJETA DE ESTAMPILLA QR CALIBRADA PARA SOLIDWORKS (.SLDDRW) */}
              <div className="p-3.5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 shadow-xs space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold uppercase text-[#1E293B] dark:text-slate-200">
                    <QrCode size={15} className="text-[#2E435B] dark:text-[#D4AF37]" />
                    <span>Estampilla QR Oficial para SolidWorks (.SLDDRW)</span>
                  </div>
                  <span className="text-[10px] font-bold tabular-nums px-2 py-0.5 rounded bg-[#1E293B] text-[#D4AF37] font-mono">
                    220×96 px • Nivel H
                  </span>
                </div>

                <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-slate-50 dark:bg-slate-900 p-2.5 rounded-xl border border-slate-200 dark:border-slate-800">
                  <SolidWorksStampPreview product={selectedOrder} />

                  <div className="flex flex-col gap-2 w-full sm:flex-1">
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await copyBlueprintQrToClipboard(selectedOrder);
                        } catch (err) {
                          alert(err.message || 'No se pudo copiar la estampilla QR.');
                        }
                      }}
                      className="w-full py-2.5 px-3 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] text-white font-semibold text-xs uppercase flex items-center justify-center gap-1.5 shadow-xs transition-all cursor-pointer"
                    >
                      <Copy size={14} />
                      <span>Copiar QR para Plano (SolidWorks)</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => downloadBlueprintQrPng(selectedOrder)}
                      className="w-full py-2 px-3 rounded-lg bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 font-semibold text-xs uppercase flex items-center justify-center gap-1.5 shadow-2xs transition-all cursor-pointer"
                    >
                      <Download size={14} />
                      <span>Descargar PNG (440×192 px)</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* ALERTA NIVEL 1: ESTADO DE MATERIAS PRIMAS DE ESTE PRODUCTO (codpt) */}
              {prodMatInfo && prodMatInfo.status !== 'SIN_REQUERIMIENTOS' && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveAlertMaterials(prodMatInfo.materials);
                    setShowMaterialsAlertModal(true);
                  }}
                  className={`w-full p-3.5 rounded-2xl flex flex-col gap-1.5 text-left font-black text-xs sm:text-sm uppercase transition-all shadow-sm border cursor-pointer ${
                    prodMatInfo.status === 'SIN_STOCK'
                      ? 'bg-red-500/15 text-red-900 dark:text-red-400 border-red-500/40 hover:bg-red-500/25'
                      : prodMatInfo.status === 'PENDIENTE_ENTREGA'
                      ? 'bg-amber-500/15 text-amber-900 dark:text-amber-400 border-amber-500/40 hover:bg-amber-500/25'
                      : 'bg-emerald-500/15 text-emerald-900 dark:text-emerald-400 border-emerald-500/40 hover:bg-emerald-500/25'
                  }`}
                >
                  <div className="w-full flex items-center justify-between gap-2">
                    <span className="truncate">
                      {prodMatInfo.status === 'SIN_STOCK' && `🚨 SIN STOCK EN ALMACÉN (${prodMatInfo.sinStockCount} INSUMO(S) EN 0)`}
                      {prodMatInfo.status === 'PENDIENTE_ENTREGA' && `⚠️ PENDIENTE ENTREGA ALMACÉN (${prodMatInfo.pendienteEntregaCount} POR ENTREGAR)`}
                      {prodMatInfo.status === 'COMPLETO' && `✅ INSUMOS COMPLETOS (${prodMatInfo.materials.length} REFERENCIAS)`}
                    </span>
                    <span className="text-xs underline shrink-0">Ver Detalle</span>
                  </div>
                  {prodMatInfo.faltantes && prodMatInfo.faltantes.length > 0 && (
                    <div className="w-full pt-1.5 border-t border-current/20 flex flex-col gap-1 text-xs font-bold">
                      {prodMatInfo.faltantes.slice(0, 3).map((mat, idx) => (
                        <div key={idx} className="flex items-center justify-between gap-2">
                          <span className="truncate">
                            • {mat.referencia || mat.descripcion || mat.idreferencia} (Falta: {mat.pendiente} {mat.idunidad || ''})
                          </span>
                          {mat.numero_rq && mat.numero_rq !== 'S/N' && (
                            <span className="font-mono shrink-0 underline">RQ: {mat.numero_rq}</span>
                          )}
                        </div>
                      ))}
                      {prodMatInfo.faltantes.length > 3 && (
                        <span className="text-[11px] opacity-80">+ {prodMatInfo.faltantes.length - 3} insumo(s) más...</span>
                      )}
                    </div>
                  )}
                </button>
              )}

              {/* BANNER DE SOLO LECTURA */}
              {(() => {
                const canEdit = supervisorProfile?.area === 'Administrador / Todos' || String(supervisorProfile?.area || '').trim() === String(selectedOrder.areaActual).trim();
                if (!canEdit) {
                  return (
                    <div className="bg-red-500/10 border border-red-500/30 p-4 rounded-2xl mb-4 flex gap-3 items-start animate-in zoom-in">
                      <AlertCircle className="text-red-800 dark:text-red-500 shrink-0 mt-0.5" />
                      <div>
                        <h4 className="font-black text-red-800 dark:text-red-500 uppercase text-base lg:text-lg">Módulo de Solo Lectura</h4>
                        <p className="text-base lg:text-lg font-bold text-red-700/90 dark:text-red-400/90 mt-1">Este producto se encuentra físicamente en <span className="text-red-800 dark:text-red-500 underline">{selectedOrder.areaActual}</span>. Solo puedes auditar su histórico; no puedes registrar avances ni transferencias desde tu sección.</p>
                      </div>
                    </div>
                  );
                }
                return null;
              })()}

              {/* Acordeón Planta */}
              <div className="theme-bg-card border theme-border rounded-2xl overflow-hidden shadow-sm">
                 <button type="button" onClick={() => setOpenSection(openSection === 'planta' ? null : 'planta')} className="w-full p-4 flex items-center justify-between bg-[var(--color-surface)] theme-text-main hover:brightness-110 transition-colors">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-black/20 rounded-lg"><History size={18}/></div>
                        <span className="font-black text-lg lg:text-xl theme-text-main uppercase tracking-wide">Avance en Planta</span>
                    </div>
                    {openSection === 'planta' ? <ChevronUp size={"1.2em"}/> : <ChevronDown size={"1.2em"}/>}
                 </button>
                 {openSection === 'planta' && (
                    <div className="p-4 space-y-4 animate-in slide-in-from-top-2 bg-[var(--color-base)]">
                        {(() => {
                          const canEdit = supervisorProfile?.area === 'Administrador / Todos' || String(supervisorProfile?.area || '').trim() === String(selectedOrder.areaActual).trim();
                          if (!canEdit) return null;
                          return (
                            <>
                              <input value={tempOperario} onChange={e=>setTempOperario(e.target.value)} className="w-full p-3.5 rounded-xl theme-bg-input border theme-border font-bold text-base lg:text-lg outline-none theme-text-primary placeholder:theme-text-main/40" placeholder="NOMBRE OPERARIO..." />
                        <select value={tempShiftActivity} onChange={e=>setTempShiftActivity(e.target.value)} className="w-full p-3.5 rounded-xl theme-bg-input border theme-border font-black text-base lg:text-lg uppercase outline-none theme-text-main">{CONFIG_PROCESOS[selectedOrder.areaActual]?.map(st=><option key={st} value={st}>{st}</option>)}</select>
                        <div className="relative">
                            <textarea value={shiftNoteText} onChange={e=>setShiftNoteText(e.target.value)} className="w-full p-3.5 rounded-xl theme-bg-input border theme-border font-medium text-base lg:text-lg h-20 outline-none theme-text-primary placeholder:theme-text-main/40" placeholder="NOVEDADES / FALTANTES..."></textarea>
                            <button type="button" onClick={()=>toggleMic('planta')} className={`absolute bottom-3 right-3 p-2 rounded-lg ${isListening && activeDictationTarget.current === 'planta' ? 'bg-red-500 text-white animate-pulse' : 'bg-[var(--color-primary)]/20 theme-text-primary'}`}>{isListening && activeDictationTarget.current === 'planta' ? <Mic size={"1.2em"}/> : <MicOff size={"1.2em"}/>}</button>
                        </div>
                        <div className="flex gap-2">
                            <label className="flex-1 cursor-pointer bg-black/20 border border-[var(--color-primary)]/30 theme-text-main py-3 rounded-xl flex items-center justify-center gap-2 font-black text-base lg:text-lg uppercase hover:bg-black/40 transition-colors">
                                <Camera size={"1.2em"}/> Cámara
                                <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => handleImageUpload(e, setTempPhoto)} />
                            </label>
                            <label className="flex-1 cursor-pointer bg-[var(--color-primary)]/10 border border-[var(--color-primary)]/30 theme-text-main py-3 rounded-xl flex items-center justify-center gap-2 font-black text-base lg:text-lg uppercase hover:bg-[var(--color-primary)]/20 transition-colors">
                                <ImageIcon size={"1.2em"}/> Galería
                                <input type="file" accept="image/*" className="hidden" onChange={(e) => handleImageUpload(e, setTempPhoto)} />
                            </label>
                        </div>
                        {tempPhoto && <img src={tempPhoto} alt="preview" className="w-full h-32 object-cover rounded-xl border theme-border" />}
                          <div className="flex flex-col gap-3 mt-4">
                              <label className="flex items-center justify-between p-4 rounded-xl border cursor-pointer select-none transition-colors duration-200 theme-bg-input theme-border hover:border-green-500 group">
                                <span className={`text-sm md:text-base font-black uppercase transition-colors ${isTerminadoLocal ? 'text-green-500' : 'theme-text-muted group-hover:theme-text-primary'}`}>
                                  {isTerminadoLocal ? '✅ MARCADO COMO TERMINADO' : 'MARCAR COMO TERMINADO'}
                                </span>
                                <div className={`w-14 h-7 rounded-full flex items-center p-1 transition-colors ${isTerminadoLocal ? 'bg-green-500 shadow-[0_0_10px_rgba(34,197,94,0.5)]' : 'bg-black/20 dark:bg-[var(--color-surface)]/10'}`}>
                                  <div className={`w-5 h-5 rounded-full bg-[var(--color-surface)] transition-transform ${isTerminadoLocal ? 'translate-x-7' : 'translate-x-0'}`} />
                                </div>
                                <input type="checkbox" className="hidden" checked={isTerminadoLocal} onChange={(e) => setIsTerminadoLocal(e.target.checked)} />
                              </label>

                              <button type="button" onClick={() => addShiftNote(isTerminadoLocal)} className="w-full bg-[var(--color-primary)] text-[var(--color-surface)] font-black uppercase text-base lg:text-lg py-4 rounded-xl border border-[var(--color-border)] transition-all duration-200 hover:brightness-125 active:scale-95 shadow-md">
                                Guardar Avance
                              </button>
                          </div>
                            </>
                          );
                        })()}
                        
                        <div className="mt-4 pt-4 border-t border-black/20 space-y-2">
                            <button type="button" onClick={() => setShowHistoryPlanta(!showHistoryPlanta)} className="w-full flex items-center justify-between text-base font-black theme-text-muted uppercase tracking-widest bg-black/10 p-2 rounded-lg hover:bg-black/20 transition-colors">
                                <span>Ver Histórico Producción ({unifiedBitacoraTurnos?.length || 0})</span>
                                {showHistoryPlanta ? <ChevronUp size={"1.2em"}/> : <ChevronDown size={"1.2em"}/>}
                            </button>
                            {showHistoryPlanta && (unifiedBitacoraTurnos || []).slice().reverse().map((n, i) => (
                                <div key={i} className="theme-bg-input p-3 rounded-xl border theme-border relative group animate-in slide-in-from-top-2">
                                    <button type="button" onClick={() => shareToWhatsApp('tech', n)} className="absolute top-3 right-3 text-[#25D366] hover:scale-110 transition-transform"><MessageSquare size={"1.2em"} /></button>
                                    <div className="flex justify-between items-center mb-1 pr-8"><span className="text-base lg:text-lg font-black theme-text-main uppercase">{n.actividad}</span><span className="text-base text-sm font-bold theme-text-muted">{new Date(n.fecha).toLocaleString()}</span></div>
                                    <p className="text-base lg:text-lg italic theme-text-muted my-1">"{n.nota}"</p>
                                    {n.foto && <button type="button" onClick={()=>safeOpenEvidenceUrl(n.foto)} className="text-base font-black theme-text-main flex items-center gap-1 mt-1"><ImageIcon size={"1.2em"}/> Ver Evidencia</button>}
                                    <div className="flex justify-between items-end mt-2"><span className="text-base font-black uppercase theme-text-main">OP: {n.operario}</span><span className="text-base text-sm font-bold theme-text-muted uppercase">SUP: {n.supervisor}</span></div>
                                </div>
                            ))}
                        </div>
                    </div>
                 )}
              </div>

              {/* Acordeón Calidad */}
              <div className="theme-bg-card border theme-border rounded-2xl overflow-hidden shadow-sm">
                 <button type="button" onClick={() => setOpenSection(openSection === 'calidad' ? null : 'calidad')} className="w-full p-4 flex items-center justify-between bg-[var(--color-surface)] theme-text-main hover:brightness-110 transition-colors">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-black/20 rounded-lg"><UserCheck size={18}/></div>
                        <span className="font-black text-lg lg:text-xl theme-text-main uppercase tracking-wide">Inspección Calidad</span>
                    </div>
                    {openSection === 'calidad' ? <ChevronUp size={"1.2em"}/> : <ChevronDown size={"1.2em"}/>}
                 </button>
                 {openSection === 'calidad' && (
                    <div className="p-4 space-y-4 animate-in slide-in-from-top-2 bg-[var(--color-base)]">
                        {(() => {
                          const canEdit = supervisorProfile?.area === 'Administrador / Todos' || String(supervisorProfile?.area || '').trim() === String(selectedOrder.areaActual).trim();
                          if (!canEdit) return null;
                          return (
                            <>
                              <div className="flex gap-2">
                            <button type="button" onClick={()=>setCalidadState('APROBADO')} className={`flex-1 py-3 rounded-xl font-black text-base lg:text-lg uppercase transition-colors border border-[var(--color-border)] transition-colors duration-200  hover:brightness-125 active:scale-95 ${calidadState==='APROBADO' ? 'bg-green-500 text-white border-green-700' : 'bg-black/20 theme-text-primary border-transparent'}`}>APROBADO</button>
                            <button type="button" onClick={()=>setCalidadState('RETRABAJO')} className={`flex-1 py-3 rounded-xl font-black text-base lg:text-lg uppercase transition-colors border border-[var(--color-border)] transition-colors duration-200  hover:brightness-125 active:scale-95 ${calidadState==='RETRABAJO' ? 'bg-yellow-500 text-white border-yellow-700' : 'bg-black/20 theme-text-primary border-transparent'}`}>RETRABAJO</button>
                            <button type="button" onClick={()=>setCalidadState('RECHAZADO')} className={`flex-1 py-3 rounded-xl font-black text-base lg:text-lg uppercase transition-colors border border-[var(--color-border)] transition-colors duration-200  hover:brightness-125 active:scale-95 ${calidadState==='RECHAZADO' ? 'bg-red-500 text-white border-red-700' : 'bg-black/20 theme-text-primary border-transparent'}`}>RECHAZADO</button>
                        </div>
                        <input value={calidadInspector} onChange={e=>setCalidadInspector(e.target.value)} className="w-full p-3.5 rounded-xl theme-bg-input border theme-border font-bold text-base lg:text-lg outline-none theme-text-primary placeholder:theme-text-main/40" placeholder="NOMBRE INSPECTOR..." />
                        <div className="relative">
                            <textarea value={calidadNota} onChange={e=>setCalidadNota(e.target.value)} className="w-full p-3.5 rounded-xl theme-bg-input border theme-border font-medium text-base lg:text-lg h-20 outline-none theme-text-primary placeholder:theme-text-main/40" placeholder="OBSERVACIONES DE CALIDAD..."></textarea>
                            <button type="button" onClick={()=>toggleMic('calidad')} className={`absolute bottom-3 right-3 p-2 rounded-lg ${isListening && activeDictationTarget.current === 'calidad' ? 'bg-red-500 text-white animate-pulse' : 'bg-[var(--color-primary)]/20 theme-text-primary'}`}>{isListening && activeDictationTarget.current === 'calidad' ? <Mic size={"1.2em"}/> : <MicOff size={"1.2em"}/>}</button>
                        </div>
                        <div className="flex gap-2">
                            <label className="flex-1 cursor-pointer bg-black/20 border border-[var(--color-primary)]/30 theme-text-main py-3 rounded-xl flex items-center justify-center gap-2 font-black text-base lg:text-lg uppercase hover:bg-black/40 transition-colors">
                                <Camera size={"1.2em"}/> Cámara
                                <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => handleImageUpload(e, setCalidadPhoto)} />
                            </label>
                            <label className="flex-1 cursor-pointer bg-[var(--color-primary)]/10 border border-[var(--color-primary)]/30 theme-text-main py-3 rounded-xl flex items-center justify-center gap-2 font-black text-base lg:text-lg uppercase hover:bg-[var(--color-primary)]/20 transition-colors">
                                <ImageIcon size={"1.2em"}/> Galería
                                <input type="file" accept="image/*" className="hidden" onChange={(e) => handleImageUpload(e, setCalidadPhoto)} />
                            </label>
                        </div>
                        {calidadPhoto && <img src={calidadPhoto} alt="preview" className="w-full h-32 object-cover rounded-xl border theme-border" />}
                        <div className="grid grid-cols-4 gap-2 mt-2">
                            <button type="button" onClick={addQualityNote} className="col-span-4 bg-[var(--color-primary)] text-[var(--color-surface)] font-black uppercase text-base lg:text-lg py-3.5 rounded-xl border border-[var(--color-border)] transition-colors duration-200   hover:brightness-125 active:scale-95">Guardar Inspección</button>
                        </div>
                            </>
                          );
                        })()}

                        <div className="mt-4 pt-4 border-t border-black/20 space-y-2">
                            <button type="button" onClick={() => setShowHistoryCalidad(!showHistoryCalidad)} className="w-full flex items-center justify-between text-base font-black theme-text-muted uppercase tracking-widest bg-black/10 p-2 rounded-lg hover:bg-black/20 transition-colors">
                                <span>Ver Histórico Calidad ({unifiedBitacoraCalidad?.length || 0})</span>
                                {showHistoryCalidad ? <ChevronUp size={"1.2em"}/> : <ChevronDown size={"1.2em"}/>}
                            </button>
                            {showHistoryCalidad && (unifiedBitacoraCalidad || []).slice().reverse().map((n, i) => (
                                <div key={i} className={`theme-bg-input p-3 rounded-xl border relative animate-in slide-in-from-top-2 ${n.estado==='APROBADO' ? 'border-green-500/30' : n.estado==='RETRABAJO' ? 'border-yellow-500/30' : 'border-red-500/30'}`}>
                                    <button type="button" onClick={() => shareToWhatsApp('calidad', n)} className="absolute top-3 right-3 text-[#25D366] hover:scale-110 transition-transform"><MessageSquare size={"1.2em"} /></button>
                                    <div className="flex justify-between items-center mb-1 pr-8"><span className={`text-base lg:text-lg font-black uppercase ${n.estado==='APROBADO' ? 'text-green-800 dark:text-green-500' : n.estado==='RETRABAJO' ? 'text-yellow-800 dark:text-yellow-500' : 'text-red-800 dark:text-red-500'}`}>{n.estado}</span><span className="text-base text-sm font-bold theme-text-muted">{new Date(n.fecha).toLocaleString()}</span></div>
                                    <p className="text-base lg:text-lg italic theme-text-muted my-1">"{n.observacion}"</p>
                                    {n.foto && <button type="button" onClick={()=>safeOpenEvidenceUrl(n.foto)} className="text-base font-black theme-text-main flex items-center gap-1 mt-1"><ImageIcon size={"1.2em"}/> Ver Evidencia</button>}
                                    <div className="flex justify-between items-end mt-2"><span className="text-base font-black uppercase theme-text-main">INSP: {n.inspector}</span><span className="text-base text-sm font-bold theme-text-muted uppercase">SUP: {n.supervisor}</span></div>
                                </div>
                            ))}
                        </div>
                    </div>
                 )}
              </div>

              {/* Acordeón Entregas */}
              <div className="theme-bg-card border theme-border rounded-2xl overflow-hidden shadow-sm">
                 <button type="button" onClick={() => setOpenSection(openSection === 'entrega' ? null : 'entrega')} className="w-full p-4 flex items-center justify-between bg-[var(--color-surface)] theme-text-main hover:brightness-110 transition-colors">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-black/20 rounded-lg"><ArrowRightLeft size={18}/></div>
                        <span className="font-black text-lg lg:text-xl theme-text-main uppercase tracking-wide">Entregas Sección</span>
                    </div>
                    {openSection === 'entrega' ? <ChevronUp size={"1.2em"}/> : <ChevronDown size={"1.2em"}/>}
                 </button>
                 {openSection === 'entrega' && (
                    <div className="p-4 space-y-4 animate-in slide-in-from-top-2 bg-[var(--color-base)]">
                        {(() => {
                          const canEdit = supervisorProfile?.area === 'Administrador / Todos' || String(supervisorProfile?.area || '').trim() === String(selectedOrder.areaActual).trim();
                          if (!canEdit) return null;

                          const isGerente = supervisorProfile?.area === "Administrador / Todos";
                          const isDiseno = supervisorProfile?.area === "Diseño";
                          const isProgramacion = supervisorProfile?.area === "Programación CNC";
                          
                          let allowedAreas = [];
                          if (isGerente) {
                            allowedAreas = AREAS || [];
                          } else if (isDiseno || isProgramacion) {
                            allowedAreas = ["Programación CNC", ...(AREAS_PLANTA || [])];
                          } else {
                            allowedAreas = (ROUTING_MAP && ROUTING_MAP[supervisorProfile?.area]) || [];
                          }

                          const toggleAssignedPersonnel = (area, person) => {
                            setTempAssignedPersonnel(prev => {
                              const current = prev[area] || [];
                              if (current.includes(person)) {
                                return { ...prev, [area]: current.filter(p => p !== person) };
                              } else {
                                return { ...prev, [area]: [...current, person] };
                              }
                            });
                          };

                          const toggleAreaSelection = (areaName) => {
                            setTempTransferAreas(prev => {
                              const list = Array.isArray(prev) ? prev : [];
                              if (list.includes(areaName)) {
                                return list.filter(a => a !== areaName);
                              } else {
                                return [...list, areaName];
                              }
                            });
                          };
                        
                          const getWorkload = (person) => {
                            return (orders || []).filter(o => {
                                if (!o || !o.asignado_a) return false;
                                if (Array.isArray(o.asignado_a)) return o.asignado_a.includes(person);
                                if (typeof o.asignado_a === 'string') return o.asignado_a.includes(person);
                                return false;
                            }).filter(o => o.estadoInterno !== 'DESPACHADO' && o.estado !== 'ENTREGADO').length;
                          };

                          return (
                            <>
                              <div className="w-full">
                                    {(() => {
                                        if (!inventoryReservations || typeof inventoryReservations.getProductRouting !== 'function') return null;
                                        const autoRouting = inventoryReservations.getProductRouting(
                                            selectedOrder.pedidoNum,
                                            selectedOrder.codArticulo || selectedOrder.codigo_item,
                                            selectedOrder
                                        );
                                        if (!autoRouting || !autoRouting.requiredAreas || autoRouting.requiredAreas.length === 0) return null;

                                        const coveredAreas = new Set();
                                        (familyOrders || []).forEach(fo => {
                                            if (fo.areaActual) coveredAreas.add(fo.areaActual);
                                            if (fo.transferenciaPendiente?.haciaArea) coveredAreas.add(fo.transferenciaPendiente.haciaArea);
                                            (fo.historial || []).forEach(h => {
                                                autoRouting.requiredAreas.forEach(ra => {
                                                    if ((h.accion || '').toUpperCase().includes(ra.toUpperCase())) {
                                                        coveredAreas.add(ra);
                                                    }
                                                });
                                            });
                                        });

                                        const missingRequiredAreas = autoRouting.requiredAreas.filter(
                                            ra => !coveredAreas.has(ra) && ra !== selectedOrder.areaActual
                                        );

                                        return (
                                            <div className="mb-4 p-3.5 rounded-2xl border-2 border-indigo-500/40 bg-indigo-500/10 shadow-sm">
                                                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                                                    <div>
                                                        <span className="text-xs md:text-sm font-black uppercase text-indigo-700 dark:text-indigo-300 block">
                                                            🛡️ Ruta Detectada por Insumos RQ y Acabados (Anti-Error Humano)
                                                        </span>
                                                        <span className="text-[11px] font-bold theme-text-muted">
                                                            Áreas por las que debe pasar este producto según sus materiales de almacén y ficha ERP:
                                                        </span>
                                                    </div>
                                                    {missingRequiredAreas.length > 0 && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setTempTransferAreas(prev => {
                                                                    const current = Array.isArray(prev) ? prev : [];
                                                                    return Array.from(new Set([...current, ...missingRequiredAreas.filter(a => a !== 'Ensamble')]));
                                                                });
                                                            }}
                                                            className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black uppercase shadow-sm transition-colors cursor-pointer"
                                                        >
                                                            ⚡ Seleccionar Áreas Paralelas ({missingRequiredAreas.filter(a => a !== 'Ensamble').length})
                                                        </button>
                                                    )}
                                                </div>
                                                <div className="flex flex-wrap gap-1.5 mt-2">
                                                    {autoRouting.requiredAreas.map(reqArea => {
                                                        const isAlreadyCovered = coveredAreas.has(reqArea);
                                                        const isSelected = (tempTransferAreas || []).includes(reqArea);
                                                        const reasons = autoRouting.reasonsByArea?.[reqArea] || [];
                                                        return (
                                                            <button
                                                                key={reqArea}
                                                                type="button"
                                                                title={reasons.join(' | ')}
                                                                onClick={() => toggleAreaSelection(reqArea)}
                                                                className={`px-2.5 py-1 rounded-lg text-xs font-black uppercase border transition-all flex items-center gap-1 cursor-pointer ${
                                                                    isSelected
                                                                        ? 'bg-indigo-600 text-white border-indigo-700 shadow-sm'
                                                                        : isAlreadyCovered
                                                                        ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/40'
                                                                        : 'bg-amber-500/15 text-amber-900 dark:text-amber-300 border-amber-500/40 hover:bg-amber-500/25'
                                                                }`}
                                                            >
                                                                <span>{isSelected ? '✓' : isAlreadyCovered ? '✅' : '⚠️'}</span>
                                                                <span>{reqArea}</span>
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                        );
                                    })()}
                                    <label className="theme-text-main font-black text-base lg:text-lg uppercase text-center w-full block mb-3">DESTINO(S) DE TRANSFERENCIA:</label>
                                    
                                    <div className="group border-2 border-blue-500/60 rounded-2xl overflow-hidden mb-3.5 shadow-sm">
                                        <div style={{ color: '#1e3a8a', backgroundColor: '#dbeafe', borderColor: '#3b82f6' }} className="p-3.5 text-base lg:text-lg font-black uppercase flex justify-between items-center cursor-pointer hover:brightness-95 transition-colors">
                                            <span>Administrativo</span>
                                            <ChevronDown size="1.2em" className="group-hover:rotate-180 transition-transform duration-300" />
                                        </div>
                                        <div className="max-h-0 group-hover:max-h-[800px] overflow-hidden transition-all duration-500 ease-in-out">
                                            <div className="grid grid-cols-2 md:grid-cols-3 gap-2 p-2.5 bg-slate-50 dark:bg-slate-900">
                                                {(AREAS_ADMIN || []).map(a => {
                                             const isSelected = (tempTransferAreas || []).includes(a);
                                             const isDisabled = !(allowedAreas || []).includes(a);
                                             return (
                                               <React.Fragment key={a}>
                                                 <button type="button" disabled={isDisabled}
                                                     onClick={() => toggleAreaSelection(a)}
                                                     style={isSelected 
                                                         ? { color: '#ffffff', backgroundColor: '#1d4ed8', borderColor: '#1e40af' }
                                                         : isDisabled 
                                                         ? { color: '#64748b', backgroundColor: '#e2e8f0', borderColor: '#cbd5e1', opacity: 0.5, cursor: 'not-allowed' }
                                                         : { color: '#0f172a', backgroundColor: '#eff6ff', borderColor: '#3b82f6' }
                                                     }
                                                     className="p-2.5 min-h-[3.5rem] flex items-center justify-center rounded-xl text-sm md:text-base lg:text-sm font-black uppercase transition-all text-center shadow-sm leading-tight border-2">
                                                     {isSelected ? `✓ ${a}` : a}
                                                 </button>
                                                 {a === "Diseño" && isSelected && isGerente && (
                                                     <div className="col-span-2 md:col-span-3 mt-1 mb-2 p-4 rounded-xl bg-blue-500/10 border border-blue-500/30 animate-in slide-in-from-top-2">
                                                         <label className="theme-text-main font-black text-sm md:text-base uppercase text-center w-full block mb-2">Asignar a Diseñador(es):</label>
                                                         <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                                                             {(PERSONAL_DISENO || []).map(person => {
                                                                 const isAssigned = (tempAssignedPersonnel?.["Diseño"] || []).includes(person);
                                                                 const load = getWorkload(person);
                                                                 return (
                                                                     <button key={person} type="button" onClick={() => toggleAssignedPersonnel("Diseño", person)} className={`p-2 rounded-lg font-bold text-sm md:text-base flex justify-between items-center transition-colors border shadow-sm ${isAssigned ? 'bg-blue-600 text-white border-blue-600' : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 border-blue-400/50 hover:bg-blue-100'}`}>
                                                                         <span>{person}</span>
                                                                         <span className={`px-2 py-0.5 rounded-full text-sm ml-1 font-black ${isAssigned ? 'bg-black/20 text-white' : 'bg-blue-200 text-blue-900 dark:bg-blue-900 dark:text-blue-200'}`}>{load} prods</span>
                                                                     </button>
                                                                 )
                                                             })}
                                                         </div>
                                                     </div>
                                                 )}
                                                 {a === "Programación CNC" && isSelected && (isDiseno || isGerente) && (
                                                     <div className="col-span-2 md:col-span-3 mt-1 mb-2 p-4 rounded-xl bg-blue-500/10 border border-blue-500/30 animate-in slide-in-from-top-2">
                                                         <label className="theme-text-main font-black text-sm md:text-base uppercase text-center w-full block mb-2">Asignar a Programador(es) CNC:</label>
                                                         <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                                                             {(PERSONAL_CNC || []).map(person => {
                                                                 const isAssigned = (tempAssignedPersonnel?.["Programación CNC"] || []).includes(person);
                                                                 const load = getWorkload(person);
                                                                 return (
                                                                     <button key={person} type="button" onClick={() => toggleAssignedPersonnel("Programación CNC", person)} className={`p-2 rounded-lg font-bold text-sm md:text-base flex justify-between items-center transition-colors border shadow-sm ${isAssigned ? 'bg-blue-600 text-white border-blue-600' : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 border-blue-400/50 hover:bg-blue-100'}`}>
                                                                         <span>{person}</span>
                                                                         <span className={`px-2 py-0.5 rounded-full text-sm ml-1 font-black ${isAssigned ? 'bg-black/20 text-white' : 'bg-blue-200 text-blue-900 dark:bg-blue-900 dark:text-blue-200'}`}>{load} prods</span>
                                                                     </button>
                                                                 )
                                                             })}
                                                         </div>
                                                     </div>
                                                 )}
                                                 </React.Fragment>
                                             )
                                         })}
                                     </div>
                                 </div>
                             </div>

                             <div className="group border-2 border-amber-500/60 rounded-2xl overflow-hidden mb-3.5 shadow-sm">
                                 <div style={{ color: '#78350f', backgroundColor: '#fef3c7', borderColor: '#f59e0b' }} className="p-3.5 text-base lg:text-lg font-black uppercase flex justify-between items-center cursor-pointer hover:brightness-95 transition-colors">
                                     <span>Áreas Primarias</span>
                                     <ChevronDown size="1.2em" className="group-hover:rotate-180 transition-transform duration-300" />
                                 </div>
                                 <div className="max-h-0 group-hover:max-h-[800px] overflow-hidden transition-all duration-500 ease-in-out">
                                     <div className="grid grid-cols-2 md:grid-cols-3 gap-2 p-2.5 bg-slate-50 dark:bg-slate-900">
                                         {(AREAS_PRIMARIAS || []).map(a => {
                                             const isSelected = (tempTransferAreas || []).includes(a);
                                             const isDisabled = !(allowedAreas || []).includes(a);
                                             return (
                                                 <button key={a} type="button" disabled={isDisabled}
                                                     onClick={() => toggleAreaSelection(a)}
                                                     style={isSelected 
                                                         ? { color: '#0f172a', backgroundColor: '#f59e0b', borderColor: '#d97706' }
                                                         : isDisabled 
                                                         ? { color: '#64748b', backgroundColor: '#e2e8f0', borderColor: '#cbd5e1', opacity: 0.5, cursor: 'not-allowed' }
                                                         : { color: '#0f172a', backgroundColor: '#fffbeb', borderColor: '#f59e0b' }
                                                     }
                                                     className="p-2.5 min-h-[3.5rem] flex items-center justify-center rounded-xl text-sm md:text-base lg:text-sm font-black uppercase transition-all text-center shadow-sm leading-tight border-2">
                                                     {isSelected ? `✓ ${a}` : a}
                                                 </button>
                                             )
                                         })}
                                     </div>
                                 </div>
                             </div>

                             <div className="group border-2 border-emerald-500/60 rounded-2xl overflow-hidden mb-3.5 shadow-sm">
                                 <div style={{ color: '#064e3b', backgroundColor: '#d1fae5', borderColor: '#10b981' }} className="p-3.5 text-base lg:text-lg font-black uppercase flex justify-between items-center cursor-pointer hover:brightness-95 transition-colors">
                                     <span>Áreas de Transformación</span>
                                     <ChevronDown size="1.2em" className="group-hover:rotate-180 transition-transform duration-300" />
                                 </div>
                                 <div className="max-h-0 group-hover:max-h-[800px] overflow-hidden transition-all duration-500 ease-in-out">
                                     <div className="grid grid-cols-2 md:grid-cols-3 gap-2 p-2.5 bg-slate-50 dark:bg-slate-900">
                                         {(AREAS_SECUNDARIAS || []).map(a => {
                                             const isSelected = (tempTransferAreas || []).includes(a);
                                             const isDisabled = !(allowedAreas || []).includes(a);
                                             return (
                                                 <button key={a} type="button" disabled={isDisabled}
                                                     onClick={() => toggleAreaSelection(a)}
                                                     style={isSelected 
                                                         ? { color: '#ffffff', backgroundColor: '#047857', borderColor: '#065f46' }
                                                         : isDisabled 
                                                         ? { color: '#64748b', backgroundColor: '#e2e8f0', borderColor: '#cbd5e1', opacity: 0.5, cursor: 'not-allowed' }
                                                         : { color: '#0f172a', backgroundColor: '#ecfdf5', borderColor: '#10b981' }
                                                     }
                                                     className="p-2.5 min-h-[3.5rem] flex items-center justify-center rounded-xl text-sm md:text-base lg:text-sm font-black uppercase transition-all text-center shadow-sm leading-tight border-2">
                                                     {isSelected ? `✓ ${a}` : a}
                                                 </button>
                                             )
                                         })}
                                     </div>
                                 </div>
                             </div>

                             <div className="group border-2 border-purple-500/60 rounded-2xl overflow-hidden mb-3.5 shadow-sm">
                                 <div style={{ color: '#581c87', backgroundColor: '#f3e8ff', borderColor: '#a855f7' }} className="p-3.5 text-base lg:text-lg font-black uppercase flex justify-between items-center cursor-pointer hover:brightness-95 transition-colors">
                                     <span>Fases Finales</span>
                                     <ChevronDown size="1.2em" className="group-hover:rotate-180 transition-transform duration-300" />
                                 </div>
                                 <div className="max-h-0 group-hover:max-h-[800px] overflow-hidden transition-all duration-500 ease-in-out">
                                     <div className="grid grid-cols-2 md:grid-cols-3 gap-2 p-2.5 bg-slate-50 dark:bg-slate-900">
                                         {(AREAS_FINALES || []).map(a => {
                                             const isSelected = (tempTransferAreas || []).includes(a);
                                             const isDisabled = !(allowedAreas || []).includes(a);
                                             return (
                                                 <button key={a} type="button" disabled={isDisabled}
                                                     onClick={() => toggleAreaSelection(a)}
                                                     style={isSelected 
                                                         ? { color: '#ffffff', backgroundColor: '#7e22ce', borderColor: '#6b21a8' }
                                                         : isDisabled 
                                                         ? { color: '#64748b', backgroundColor: '#e2e8f0', borderColor: '#cbd5e1', opacity: 0.5, cursor: 'not-allowed' }
                                                         : { color: '#0f172a', backgroundColor: '#faf5ff', borderColor: '#a855f7' }
                                                     }
                                                     className="p-2.5 min-h-[3.5rem] flex items-center justify-center rounded-xl text-sm md:text-base lg:text-sm font-black uppercase transition-all text-center shadow-sm leading-tight border-2">
                                                     {isSelected ? `✓ ${a}` : a}
                                                 </button>
                                             )
                                         })}
                                     </div>
                                 </div>
                             </div>
                         </div>
                         <input type="date" value={tempTransferDate} onChange={e=>setTempTransferDate(e.target.value)} className="w-full p-3.5 bg-white dark:bg-slate-900 rounded-xl font-mono font-bold text-base lg:text-lg border-2 border-slate-400 dark:border-slate-600 outline-none focus:ring-2 focus:ring-[var(--color-primary)] text-slate-900 dark:text-white shadow-sm" />
                         <div className="grid grid-cols-1 gap-2">
                             <input id="entregadoPor" defaultValue={supervisorProfile?.name || ''} className="p-3.5 bg-white dark:bg-slate-900 rounded-xl font-black text-base lg:text-lg uppercase border-2 border-slate-400 dark:border-slate-600 outline-none focus:ring-2 focus:ring-[var(--color-primary)] text-slate-900 dark:text-white placeholder:text-slate-600 dark:placeholder:text-slate-400 shadow-sm" placeholder="FIRMA ENTREGA" />
                         </div>
                         <div className="relative">
                             <textarea value={transferNota} onChange={e=>setTransferNota(e.target.value)} className="w-full p-3.5 rounded-xl bg-white dark:bg-slate-900 border-2 border-slate-400 dark:border-slate-600 font-bold text-base lg:text-lg h-20 outline-none text-slate-900 dark:text-white placeholder:text-slate-600 dark:placeholder:text-slate-400 shadow-sm" placeholder="OBSERVACIONES DE ENTREGA..."></textarea>
                             <button type="button" onClick={()=>toggleMic('transfer')} className={`absolute bottom-3 right-3 p-2 rounded-lg ${isListening && activeDictationTarget.current === 'transfer' ? 'bg-red-500 text-white animate-pulse' : 'bg-[var(--color-primary)]/20 theme-text-primary'}`}>{isListening && activeDictationTarget.current === 'transfer' ? <Mic size={"1.2em"}/> : <MicOff size={"1.2em"}/>}</button>
                         </div>
                        <div className="flex gap-2">
                            <label className="flex-1 cursor-pointer bg-black/20 border border-[var(--color-primary)]/30 theme-text-main py-3 rounded-xl flex items-center justify-center gap-2 font-black text-base lg:text-lg uppercase hover:bg-black/40 transition-colors">
                                <Camera size={"1.2em"}/> Cámara
                                <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => handleImageUpload(e, setTransferPhoto)} />
                            </label>
                            <label className="flex-1 cursor-pointer bg-[var(--color-primary)]/10 border border-[var(--color-primary)]/30 theme-text-main py-3 rounded-xl flex items-center justify-center gap-2 font-black text-base lg:text-lg uppercase hover:bg-[var(--color-primary)]/20 transition-colors">
                                <ImageIcon size={"1.2em"}/> Galería
                                <input type="file" accept="image/*" className="hidden" onChange={(e) => handleImageUpload(e, setTransferPhoto)} />
                            </label>
                        </div>
                        {transferPhoto && <img src={transferPhoto} alt="preview" className="w-full h-32 object-cover rounded-xl border theme-border" />}
                        
                        <div className="mb-2 p-3 bg-black/5 rounded-xl border border-black/10">
                            <label className="flex items-center gap-2 cursor-pointer transition-colors">
                                <input type="checkbox" checked={tempIsPartial} onChange={(e) => { setTempIsPartial(e.target.checked); if(!e.target.checked) setTempPartialQty(0); }} className="w-5 h-5 accent-[var(--color-primary)] rounded cursor-pointer" />
                                <span className="text-base lg:text-lg font-black theme-text-main">ENTREGA PARCIAL / PARTES</span>
                            </label>
                            {tempIsPartial && (
                                <div className="mt-3 flex items-center gap-3 bg-white dark:bg-slate-900 p-3 rounded-lg border border-slate-300 dark:border-slate-700">
                                    <span className="font-bold text-sm theme-text-main">Cantidad a entregar:</span>
                                    <input type="number" min="1" max={selectedOrder.cantidad || 99999} value={tempPartialQty || ''} onChange={e => setTempPartialQty(parseInt(e.target.value) || 0)} className="w-24 p-2 bg-slate-100 dark:bg-slate-800 rounded font-bold outline-none border focus:border-[var(--color-primary)]" placeholder="Cant" />
                                    <span className="text-xs text-slate-500 font-bold">de {selectedOrder.cantidad} total (Dejar vacío si es entrega de "partes")</span>
                                </div>
                            )}
                        </div>
                        

                        <button type="button" disabled={isSubmittingTransfer} onClick={async ()=>{
                              const en = document.getElementById('entregadoPor').value.trim().toUpperCase();
                              if(en && tempTransferDate && tempTransferAreas.length > 0) {
                                if (tempIsPartial && tempTransferAreas.length === 1 && tempPartialQty && (tempPartialQty <= 0 || tempPartialQty >= (selectedOrder.cantidad || 99999))) { alert("Para una entrega parcial por cantidad, indique una cantidad válida menor al total del lote."); return; }
                                setIsSubmittingTransfer(true);
                                try {
                                  await updateTransfer(
                                    selectedOrder.id, 
                                    tempTransferAreas, 
                                    tempTransferDate, 
                                    en, 
                                    null, 
                                    tempIsPartial, 
                                    tempIsPartial && tempPartialQty ? tempPartialQty : false,
                                    null
                                  );
                                  setTempIsPartial(false);
                                } finally {
                                  setIsSubmittingTransfer(false);
                                }
                              } else {
                                alert("Debe seleccionar al menos un área de destino, firmar la entrega e indicar la fecha.");
                              }
                          }} className="w-full py-4 rounded-xl font-black uppercase text-base lg:text-lg shadow-sm border border-[var(--color-border)] transition-colors duration-200 hover:brightness-125 active:scale-95 bg-[var(--color-primary)] text-[var(--color-surface)] disabled:opacity-60">
                          {isSubmittingTransfer ? 'Registrando Entrega...' : 'Confirmar Entrega de Sección'}
                        </button>
                            </>
                          );
                        })()}

                        <div className="mt-4 pt-4 border-t border-black/20 space-y-2">
                            <button type="button" onClick={() => setShowHistoryEntrega(!showHistoryEntrega)} className="w-full flex items-center justify-between text-base font-black theme-text-muted uppercase tracking-widest bg-black/10 p-2 rounded-lg hover:bg-black/20 transition-colors">
                                <span>Ver Histórico Entregas ({unifiedHistorial?.length || 0})</span>
                                {showHistoryEntrega ? <ChevronUp size={"1.2em"}/> : <ChevronDown size={"1.2em"}/>}
                            </button>
                            {showHistoryEntrega && (unifiedHistorial || []).slice().reverse().map((h, i) => (
                                <div key={i} className="theme-bg-input p-3 rounded-xl border theme-border relative group animate-in slide-in-from-top-2">
                                    <button type="button" onClick={() => shareToWhatsApp('trazabilidad', h)} className="absolute top-3 right-3 text-[#25D366] hover:scale-110 transition-transform"><MessageSquare size={"1.2em"} /></button>
                                    <div className="flex justify-between items-center mb-2 pr-8"><span 
  className={h.accion.toUpperCase().includes("PARCIAL") ? "px-2 py-0.5 rounded text-base font-black uppercase border shadow-sm" : "bg-[var(--color-primary)]/20 theme-text-main px-2 py-0.5 rounded text-base font-black uppercase border border-[var(--color-primary)]/30"}
  style={h.accion.toUpperCase().includes("PARCIAL") ? { color: '#9a3412', backgroundColor: '#ffedd5', borderColor: '#c2410c' } : {}}
>{h.accion}</span><span className="text-base text-sm font-bold theme-text-muted">{new Date(h.fecha).toLocaleString()}</span></div>
                                    <div className="grid grid-cols-2 gap-2 text-base font-black uppercase bg-black/10 p-2 rounded-lg"><div><span className="text-base md:text-sm lg:text-sm md:text-base lg:text-lg lg:text-sm theme-text-main block uppercase">ENTREGA</span>{h.entrega}</div><div><span className="text-base md:text-sm lg:text-sm md:text-base lg:text-lg lg:text-sm theme-text-main block uppercase">RECIBE</span>{h.recibe}</div></div>
                                    {h.nota && <p className="text-base italic theme-text-muted mt-2">Obs: "{h.nota}"</p>}
                                    {h.foto && <button type="button" onClick={()=>safeOpenEvidenceUrl(h.foto)} className="text-base font-black theme-text-main flex items-center gap-1 mt-1"><ImageIcon size={"1.2em"}/> Ver Acta Firmada</button>}
                                    <div className="flex justify-end items-end mt-2"><span className="text-base text-sm font-bold theme-text-muted uppercase">SUP: {h.supervisor || 'S/N'}</span></div>
                                </div>
                            ))}
                        </div>
                    </div>
                 )}
              </div>

              {/* Acordeón Resumen de Áreas */}
              <div className="theme-bg-card border theme-border rounded-2xl overflow-hidden shadow-sm">
                <button type="button" onClick={() => setOpenSection(openSection === 'resumen_areas' ? null : 'resumen_areas')} className="w-full p-4 flex items-center justify-between bg-[var(--color-surface)] theme-text-main hover:brightness-110 transition-colors">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-black/20 rounded-lg"><Layers size={18}/></div>
                        <span className="font-black text-lg lg:text-xl theme-text-main uppercase tracking-wide">Resumen de Áreas</span>
                    </div>
                    {openSection === 'resumen_areas' ? <ChevronUp size={"1.2em"}/> : <ChevronDown size={"1.2em"}/>}
                </button>
                {openSection === 'resumen_areas' && (
                    <div className="p-4 space-y-3 animate-in slide-in-from-top-2 bg-[var(--color-base)]">
                        {detectedAreas.length === 0 ? (
                            <p className="text-sm italic theme-text-muted text-center py-2">No hay registro de áreas aún.</p>
                        ) : (
                            detectedAreas.map(areaName => {
                                const areaTurnos = unifiedBitacoraTurnos.filter(n => 
                                    n.area === areaName || 
                                    (!n.area && familyOrders.some(o => o.areaActual === areaName && (o.bitacoraTurnos || []).some(bt => bt.id === n.id || (bt.fecha === n.fecha && bt.nota === n.nota))))
                                );
                                
                                const areaCalidad = unifiedBitacoraCalidad.filter(n => 
                                    n.area === areaName || 
                                    (!n.area && familyOrders.some(o => o.areaActual === areaName && (o.bitacoraCalidad || []).some(bc => bc.id === n.id || (bc.fecha === n.fecha && bc.observacion === n.observacion))))
                                );

                                const totalRegistros = areaTurnos.length + areaCalidad.length;
                                const isExpanded = expandedResumenArea === areaName;

                                // Compute current status for this specific area
                                const isCurrentLocation = familyOrders.some(o => o.areaActual === areaName && o.estadoInterno !== 'DESPACHADO');
                                const isPendingReception = familyOrders.some(o => o.transferenciaPendiente?.haciaArea === areaName);
                                const isPartial = familyOrders.some(o => (o.areaActual === areaName && o.isPartial) || (Array.isArray(o.areas_compartidas) && o.areas_compartidas.includes(areaName)));
                                const isTransferred = !isCurrentLocation && !isPendingReception && unifiedHistorial.some(h => (h.accion || '').toUpperCase().includes(areaName.toUpperCase()));

                                let statusBadge = null;
                                if (isCurrentLocation) {
                                    statusBadge = (
                                        <span className="text-sm font-black px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 uppercase flex items-center gap-1">
                                            📍 Ubicación Actual
                                        </span>
                                    );
                                } else if (isPendingReception) {
                                    statusBadge = (
                                        <span className="text-sm font-black px-2 py-0.5 rounded-md bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30 uppercase flex items-center gap-1">
                                            ⏳ Pendiente Recepción
                                        </span>
                                    );
                                } else if (isPartial) {
                                    statusBadge = (
                                        <span 
                                            style={{ color: '#7c2d12', backgroundColor: '#ffedd5', borderColor: '#c2410c' }}
                                            className="text-sm font-black px-2.5 py-1 rounded-md border-2 uppercase flex items-center gap-1 shadow-sm"
                                        >
                                            📦 ENTREGA PARCIAL
                                        </span>
                                    );
                                } else if (isTransferred) {
                                    statusBadge = (
                                        <span className="text-sm font-black px-2 py-0.5 rounded-md bg-blue-500/20 text-blue-600 dark:text-blue-400 border border-blue-500/30 uppercase flex items-center gap-1">
                                            ✓ Entregado Exitosamente
                                        </span>
                                    );
                                }

                                return (
                                    <div key={areaName} className="theme-bg-card border theme-border rounded-xl overflow-hidden shadow-xs">
                                        <button 
                                            type="button" 
                                            onClick={() => setExpandedResumenArea(isExpanded ? null : areaName)}
                                            className="w-full p-3 flex flex-wrap items-center justify-between gap-2 bg-black/5 dark:bg-[var(--color-surface)]/5 hover:bg-black/10 transition-colors"
                                        >
                                            <div className="flex flex-wrap items-center gap-2">
                                                <span className="text-sm md:text-base font-black uppercase theme-text-main">{areaName}</span>
                                                <span className="text-sm font-bold px-2 py-0.5 rounded-full theme-bg-input theme-text-muted border theme-border">
                                                    {totalRegistros} {totalRegistros === 1 ? 'registro' : 'registros'}
                                                </span>
                                                {statusBadge}
                                            </div>
                                            {isExpanded ? <ChevronUp size={16}/> : <ChevronDown size={16}/>}
                                        </button>

                                        {isExpanded && (
                                            <div className="p-3 space-y-4 bg-[var(--color-surface)] border-t theme-border animate-in slide-in-from-top-1">
                                                {/* SECCIÓN AVANCES EN PLANTA */}
                                                <div>
                                                    <h5 className="text-sm font-black uppercase tracking-wider theme-text-main mb-2 flex items-center gap-1.5 border-b theme-border pb-1">
                                                        <History size={13} /> Historial Avances de Planta ({areaTurnos.length})
                                                    </h5>
                                                    {areaTurnos.length === 0 ? (
                                                        <p className="text-sm italic theme-text-muted pl-2">Sin avances registrados en esta área.</p>
                                                    ) : (
                                                        <div className="space-y-2">
                                                            {areaTurnos.map((n, i) => (
                                                                <div key={i} className="theme-bg-input p-2.5 rounded-lg border theme-border text-sm">
                                                                    <div className="flex justify-between items-center mb-1">
                                                                        <span className="font-black theme-text-main uppercase">{n.actividad || 'Avance'}</span>
                                                                        <span className="text-sm theme-text-muted font-bold">{new Date(n.fecha).toLocaleString()}</span>
                                                                    </div>
                                                                    <p className="italic theme-text-muted text-sm my-1">"{n.nota}"</p>
                                                                    {n.foto && (
                                                                        <button type="button" onClick={() => safeOpenEvidenceUrl(n.foto)} className="text-sm font-black theme-text-main flex items-center gap-1 mt-1">
                                                                            <ImageIcon size={12}/> Ver Evidencia
                                                                        </button>
                                                                    )}
                                                                    <div className="flex justify-between items-center mt-1 pt-1 border-t border-black/10 dark:border-white/10 text-sm">
                                                                        <span className="font-bold theme-text-main">OP: {n.operario || 'S/N'}</span>
                                                                        <span className="theme-text-muted">SUP: {n.supervisor || 'S/N'}</span>
                                                                    </div>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>

                                                {/* SECCIÓN INSPECCIÓN CALIDAD */}
                                                <div>
                                                    <h5 className="text-sm font-black uppercase tracking-wider text-blue-500 mb-2 flex items-center gap-1.5 border-b theme-border pb-1">
                                                        <UserCheck size={13} /> Inspección de Calidad ({areaCalidad.length})
                                                    </h5>
                                                    {areaCalidad.length === 0 ? (
                                                        <p className="text-sm italic theme-text-muted pl-2">Sin inspecciones registradas en esta área.</p>
                                                    ) : (
                                                        <div className="space-y-2">
                                                            {areaCalidad.map((n, i) => (
                                                                <div key={i} className="theme-bg-input p-2.5 rounded-lg border theme-border text-sm">
                                                                    <div className="flex justify-between items-center mb-1">
                                                                        <span className={`font-black text-sm px-2 py-0.5 rounded uppercase ${
                                                                            n.estado === 'APROBADO' ? 'bg-green-500/20 text-green-500 border border-green-500/30' :
                                                                            n.estado === 'RETRABAJO' ? 'bg-yellow-500/20 text-yellow-500 border border-yellow-500/30' :
                                                                            'bg-red-500/20 text-red-500 border border-red-500/30'
                                                                        }`}>{n.estado}</span>
                                                                        <span className="text-sm theme-text-muted font-bold">{new Date(n.fecha).toLocaleString()}</span>
                                                                    </div>
                                                                    <p className="italic theme-text-muted text-sm my-1">"{n.observacion}"</p>
                                                                    {n.foto && (
                                                                        <button type="button" onClick={() => safeOpenEvidenceUrl(n.foto)} className="text-sm font-black theme-text-main flex items-center gap-1 mt-1">
                                                                            <ImageIcon size={12}/> Ver Evidencia
                                                                        </button>
                                                                    )}
                                                                    <div className="flex justify-between items-center mt-1 pt-1 border-t border-black/10 dark:border-white/10 text-sm">
                                                                        <span className="font-bold theme-text-main">INSP: {n.inspector || 'S/N'}</span>
                                                                        <span className="theme-text-muted">SUP: {n.supervisor || 'S/N'}</span>
                                                                    </div>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            })
                        )}
                    </div>
                )}
              </div>
            </div>
          </div>
        </div>
      
  );
};

export default OrderDetailsModal;

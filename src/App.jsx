import React, { Suspense, lazy, useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { supabase } from './supabaseClient';
import { deepSanitize } from './utils/security';
import { matchesFlexibleSearch } from './utils/searchFilter';
import {
  validatePlantSubmissionText,
  sanitizePlantText,
  sanitizeShiftNoteEntry,
  sanitizeQualityNoteEntry
} from './utils/inputSecurity';
import { SUPERVISORES, CONFIG_PROCESOS, AREAS_RECEPCION, AREAS } from './utils/constants';
import { safeStorage, safeSessionStorage, getLocalYYYYMMDD, formatLocalDate, getDaysLeft, isOrderDelayed, getOrderEffectiveDeliveryDate, buildAlertsByPedidoMap } from './utils/helpers';
import { useSupabaseData } from './hooks/useSupabaseData';
import { useInventoryMRP } from './hooks/useInventoryMRP';
import { useOrders } from './hooks/useOrders';
import { searchInRibisoft, loginEnGoogle, registrarEnGoogle } from './services/api';
import { Plus, MessageSquare, Clock, ArrowRightLeft, Search, UserCheck, MapPin, History, Mic, MicOff, Calendar, FileText, Camera, User, AlertTriangle, Bell, Megaphone, Trash2, LayoutList, AlertCircle, BarChart2, Lock, LogOut, Info, Printer, Package, Sun, Moon, Image as ImageIcon, CheckCircle, ChevronDown, ChevronUp, FolderOpen, FlaskConical, Menu, X } from 'lucide-react';

import { AppContextProvider, useAppContext } from './context/AppContext';

import { useVoiceInput } from './hooks/useVoiceInput';
import { useImageProcessor } from './hooks/useImageProcessor';
import { executeTransfer, executeReception, executeDispatch } from './services/OrderOperationsService';
import { shareToWhatsApp } from './services/NotificationService';
import { executeExcelSearch, fillFormWithResult as fillFormWithResultWrapper } from './services/ExternalSearchService';

import { parseCdiQRCodePayload, isEmpaquePackageQrPayload, buildProductBlueprintQrPayload, findProductByBlueprintQr } from './utils/qrPayloadParser';
import { buildDispatchPackagesDataset, syncDispatchPackagesAuditToSupabase } from './utils/dispatchAuditHelper';

import { useAppStore } from './store/useAppStore';

import LoginScreen from './components/auth/LoginScreen';
import {
  isOrderInNeutralBacklog,
  syncNov2026And2027OrdersToNeutralArea
} from './services/neutralBacklogSyncService';

// Vistas principales y secundarias cargadas bajo demanda tras iniciar sesión (Code Splitting)
const FilterControls = lazy(() => import('./components/ui/FilterControls'));
const OrderGrid = lazy(() => import('./components/lists/OrderGrid'));
const Header = lazy(() => import('./components/layout/Header'));
const Sidebar = lazy(() => import('./components/layout/Sidebar'));
const EtpSupervisorDashboard = lazy(() => import('./components/views/EtpSupervisorDashboard'));
const NeutralAreaBacklogView = lazy(() => import('./components/views/NeutralAreaBacklogView'));
const DispatchHistoryTable = lazy(() => import('./components/views/DispatchHistoryTable'));
const DossierDashboard = lazy(() => import('./components/views/DossierDashboard'));
const TVMonitorBoard = lazy(() => import('./components/views/TVMonitorBoard'));
const PublicPdfViewer = lazy(() => import('./components/views/PublicPdfViewer'));
const PackingListsModal = lazy(() => import('./components/modals/PackingListsModal'));
const DispatchReceptionModal = lazy(() => import('./components/modals/DispatchReceptionModal'));
const PlantPlannerModal = lazy(() => import('./components/modals/PlantPlannerModal'));
const QualityDashboardModal = lazy(() => import('./components/modals/QualityDashboardModal'));
const AdvancedExecutiveDashboard = lazy(() => import('./components/modals/AdvancedExecutiveDashboard'));
const QRScannerModal = lazy(() => import('./components/modals/QRScannerModal'));
const MaterialsAlertModal = lazy(() => import('./components/modals/MaterialsAlertModal'));
const CoordViewModal = lazy(() => import('./components/modals/CoordViewModal'));
const ReportConfigModal = lazy(() => import('./components/modals/ReportConfigModal'));
const LogisticsDispatchModal = lazy(() => import('./components/modals/LogisticsDispatchModal'));
const GroupDetailsModal = lazy(() => import('./components/orders/GroupDetailsModal'));
const AddOrderModal = lazy(() => import('./components/orders/AddOrderModal'));
const RecetarioModal = lazy(() => import('./components/orders/RecetarioModal'));
const ReceptionModal = lazy(() => import('./components/orders/ReceptionModal'));
const CoordinationModal = lazy(() => import('./components/orders/CoordinationModal'));
const ReportPreviewModal = lazy(() => import('./components/orders/ReportPreviewModal'));
const OrderDetailsModal = lazy(() => import('./components/orders/OrderDetailsModal'));
const BulkOrderDetailsModal = lazy(() => import('./components/orders/BulkOrderDetailsModal'));

const LazyFallbackOverlay = (
  <div className="fixed inset-0 z-[120] bg-slate-900/20 backdrop-blur-[1px] flex items-center justify-center pointer-events-none">
    <div className="px-4 py-2.5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-700 shadow-lg text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2">
      <span className="w-3.5 h-3.5 rounded-full border-2 border-slate-400 border-t-[#D4AF37] animate-spin" />
      Cargando módulo...
    </div>
  </div>
);

const LazyInlineFallback = (
  <div className="w-full py-16 flex items-center justify-center text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
    Cargando vista...
  </div>
);
import { ErrorBoundary } from './components/ErrorBoundary';
function MainApp() {


  const [currentPage, setCurrentPage] = useState(1);
  const [coordSearchPedido, setCoordSearchPedido] = useState('');
  const [coordSearchFecha, setCoordSearchFecha] = useState('');
  const [coordSortOrder, setCoordSortOrder] = useState('asc');
  const [showTransferSuccessModal, setShowTransferSuccessModal] = useState(false);
const {
    supabaseData,
    orders, setOrders, coordinationAlerts, setCoordinationAlerts,
    packingLists, setPackingLists,
    syncOrderToSupabase, syncOrdersBatchToSupabase,
    syncAlertToSupabase, syncAlertsBatchToSupabase,
    syncPackingListsBatchToSupabase,
    inventoryReservations,
    showMaterialsAlertModal, setShowMaterialsAlertModal,
    activeAlertMaterials, setActiveAlertMaterials,
    supervisorProfile, setSupervisorProfile,
    selectedGroupPedido, setSelectedGroupPedido,
    selectedOrder, setSelectedOrder,
    areaFilter, setAreaFilter,
    viewFilter, setViewFilter,
    gridColumns, setGridColumns,
    isSidebarOpen, setIsSidebarOpen,
    showAddModal, setShowAddModal,
    showRecetarioModal,
  showEtpSupervisorModal, setShowEtpSupervisorModal, setShowRecetarioModal,
    recetarioMaximized, setRecetarioMaximized,
    showCoordinationModal, setShowCoordinationModal,
    showCoordViewModal, setShowCoordViewModal,
    showDashboardModal, setShowDashboardModal,
    showQualityModal, setShowQualityModal,
    showDispatchModal, dispatchOrders, closeDispatchModal, openDispatchModal,
    showTVMonitor, setShowTVMonitor,
    showReportConfigModal, setShowReportConfigModal,
    showReportPreviewModal, setShowReportPreviewModal,
    showPlantPlannerModal, setShowPlantPlannerModal,
    showPackingListsModal, setShowPackingListsModal,
    showDispatchReceptionModal, setShowDispatchReceptionModal,
    isRegistering, setIsRegistering,
    authError, setAuthError,
    appTheme, setAppTheme,
    savedLogins, setSavedLogins,
    openSection, setOpenSection,
    showHistoryPlanta, setShowHistoryPlanta,
    showHistoryCalidad, setShowHistoryCalidad,
    showHistoryEntrega, setShowHistoryEntrega,
    tempTransferAreas, setTempTransferAreas,
    tempAssignedPersonnel, setTempAssignedPersonnel,
    tempTransferDate, setTempTransferDate,
    tempShiftActivity, setTempShiftActivity,
    tempOperario, setTempOperario,
    shiftNoteText, setShiftNoteText,
    tempPhoto, setTempPhoto,
    calidadState, setCalidadState,
    calidadInspector, setCalidadInspector,
    calidadNota, setCalidadNota,
    calidadPhoto, setCalidadPhoto,
    transferNota, setTransferNota,
    transferPhoto, setTransferPhoto,
    tempIsPartial, setTempIsPartial,
    
    recognitionRef,
    coordList, setCoordList,
    inputManualPedido, setInputManualPedido,
    inputManualCliente, setInputManualCliente,
    inputManualFecha, setInputManualFecha,
    inputManualDetalle, setInputManualDetalle,
    excelSearchPedido, setExcelSearchPedido,
    excelSearchArticulo, setExcelSearchArticulo,
    excelSearchLoading, setExcelSearchLoading,
    excelSearchError, setExcelSearchError,
    excelSearchSuccess, setExcelSearchSuccess,
    searchResults, setSearchResults,
    showSearchSelector, setShowSearchSelector,
    duplicateError, setDuplicateError,
    repDateStart, setRepDateStart,
    repTimeStart, setRepTimeStart,
    repDateEnd, setRepDateEnd,
    repTimeEnd, setRepTimeEnd,
    repSupervisor, setRepSupervisor,
    generatedReportData, setGeneratedReportData,
    selectedBulkOrders, setSelectedBulkOrders,
    showBulkModal, setShowBulkModal,
    showDossierModal,
    showReceptionModal, setShowReceptionModal,
    setScannedQrTarget,
    showQRScannerModal, setShowQRScannerModal,
  } = useAppContext();

  // Redirección automática cuando se escanea un código QR con el lector de Google del teléfono (?qr=COLOR | EMPAQUE | DESPACHO | PLANO)
  useEffect(() => {
    if (!supervisorProfile) return;
    if (typeof window === 'undefined' || !window.location?.search) return;
    if (!window.location.search.includes('qr=')) return;

    const parsed = parseCdiQRCodePayload(window.location.href);
    if (!parsed || parsed.type === 'UNKNOWN') return;

    if (parsed.type === 'PLANO_PRODUCTO') {
      const matched = findProductByBlueprintQr(parsed, orders, supervisorProfile?.area);
      if (matched) {
        const isAdminUser =
          !supervisorProfile?.area ||
          supervisorProfile.area === 'Administrador / Todos' ||
          supervisorProfile.area === 'GENERAL';
        const towardArea = String(matched.transferenciaPendiente?.haciaArea || '').trim();
        const userAreaClean = String(supervisorProfile?.area || '').trim();
        const isRecipientOrAdmin =
          isAdminUser || !towardArea || userAreaClean === towardArea;

        if (matched.transferenciaPendiente && isRecipientOrAdmin) {
          if (
            towardArea &&
            areaFilter !== 'Todas' &&
            areaFilter !== 'Administrador / Todos' &&
            areaFilter !== towardArea
          ) {
            setAreaFilter(towardArea);
          }
          setScannedQrTarget({
            type: 'RECEPCION_QR',
            orderId: matched.id,
            pedidoNum: matched.pedidoNum,
            codArticulo: matched.codArticulo
          });
          setShowReceptionModal(true);
          window.history.replaceState({}, document.title, window.location.pathname);
          return;
        }

        const prevArea = String(matched.areaActual || '').trim();
        const isNeutralArea =
          !prevArea ||
          [
            'Área de Consulta General',
            'Área Neutra / Backlog',
            'AREA_NEUTRA',
            'COMERCIAL / VENTAS',
            'Comercial / Ventas'
          ].includes(prevArea);

        if (isNeutralArea) {
          setScannedQrTarget(parsed);
          setShowQRScannerModal(true);
        } else {
          setSelectedOrder(matched);
          setOpenSection(null);
        }
        window.history.replaceState({}, document.title, window.location.pathname);
        return;
      }

      // Esperar brevemente por si `orders` aún está descargando desde Supabase antes de activar promoción desde RIBI
      const fallbackTimer = setTimeout(() => {
        setScannedQrTarget(parsed);
        setShowQRScannerModal(true);
        window.history.replaceState({}, document.title, window.location.pathname);
      }, 1500);
      return () => clearTimeout(fallbackTimer);
    }

    if (parsed.type === 'COLOR') {
      setScannedQrTarget(parsed);
      setShowRecetarioModal(true);
      window.history.replaceState({}, document.title, window.location.pathname);
      return;
    }

    if (parsed.type === 'EMPAQUE') {
      setScannedQrTarget({ ...parsed, triggerSource: 'GLOBAL_SCAN' });
      setShowDispatchReceptionModal(true);
      window.history.replaceState({}, document.title, window.location.pathname);
      return;
    }

    if (parsed.type === 'DESPACHO') {
      if (!Array.isArray(orders) || orders.length === 0) return;
      const targetPed = String(parsed.pedidoNum || '').trim().toUpperCase();
      const matching = orders.filter(
        (o) => o && String(o.pedidoNum || '').trim().toUpperCase() === targetPed
      );
      if (matching.length > 0) {
        const first = matching[0];
        setAreaFilter('Despachos');
        setSelectedGroupPedido({
          pedido: first.pedidoNum,
          cliente: first.cliente || parsed.cliente || 'CLIENTE CDI',
          items: matching,
          scannedRemision: parsed.remision || first.guia_despacho || `REM-${first.pedidoNum}`
        });
      }
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, [
    supervisorProfile,
    orders,
    areaFilter,
    setScannedQrTarget,
    setShowRecetarioModal,
    setShowPackingListsModal,
    setShowDispatchReceptionModal,
    setShowReceptionModal,
    setShowQRScannerModal,
    setSelectedOrder,
    setOpenSection,
    setAreaFilter,
    setSelectedGroupPedido
  ]);

  // Detector global de pistola lectora USB (cuando el cursor no está escribiendo dentro de un campo de formulario)
  useEffect(() => {
    if (!supervisorProfile || typeof window === 'undefined') return undefined;
    let buffer = '';
    let lastKeyTs = 0;
    let resetTimer = null;

    const handleGlobalKeyDown = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target;
      const tag = target?.tagName ? target.tagName.toUpperCase() : '';
      const isEditable =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target?.isContentEditable);
      if (isEditable) return;

      const now = Date.now();
      if (e.key === 'Enter') {
        const candidate = buffer.trim();
        buffer = '';
        if (resetTimer) {
          clearTimeout(resetTimer);
          resetTimer = null;
        }
        if (candidate.length >= 5) {
          const pkgQr = isEmpaquePackageQrPayload(candidate);
          if (pkgQr) {
            e.preventDefault();
            if (showDispatchReceptionModal) {
              window.dispatchEvent(new CustomEvent('cdi-global-bulto-qr', { detail: pkgQr }));
            } else {
              setScannedQrTarget({ ...pkgQr, triggerSource: 'GLOBAL_SCAN' });
              setShowDispatchReceptionModal(true);
            }
          }
        }
        return;
      }

      if (e.key && e.key.length === 1) {
        if (lastKeyTs && now - lastKeyTs > 120) {
          buffer = '';
        }
        lastKeyTs = now;
        buffer += e.key;
        if (buffer.length > 260) {
          buffer = buffer.slice(-260);
        }
        if (resetTimer) clearTimeout(resetTimer);
        resetTimer = setTimeout(() => {
          buffer = '';
        }, 400);
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => {
      if (resetTimer) clearTimeout(resetTimer);
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  }, [supervisorProfile, showDispatchReceptionModal, setScannedQrTarget, setShowDispatchReceptionModal]);
  const { isListening, toggleMic, activeDictationTarget } = useVoiceInput(React.useCallback((target, text) => {
    if (target === 'transfer') setTransferNota(prev => (prev ? prev + ' ' : '') + text.trim());
    else if (target === 'planta' || target === 'shift') setShiftNoteText(prev => (prev ? prev + ' ' : '') + text.trim());
    else if (target === 'calidad') setCalidadNota(prev => (prev ? prev + ' ' : '') + text.trim());
    else if (target === 'coord') setInputManualDetalle(prev => (prev ? prev + ' ' : '') + text.trim());
  }, [setTransferNota, setShiftNoteText, setCalidadNota, setInputManualDetalle]));
  const { handleImageUpload } = useImageProcessor(setTempPhoto);
  const handleWhatsAppShare = (order) => shareToWhatsApp(order);

  const searchTerm = useAppStore(state => state.searchTerm);
  const setSearchTerm = useAppStore(state => state.setSearchTerm);
  const setMaterialsSearchTerm = useAppStore(state => state.setMaterialsSearchTerm);
  const setItemSearchTerm = useAppStore(state => state.setItemSearchTerm);
  const clientFilter = useAppStore(state => state.clientFilter);
  const setClientFilter = useAppStore(state => state.setClientFilter);
  const sortBy = useAppStore(state => state.sortBy);
  const setSortBy = useAppStore(state => state.setSortBy);


  useEffect(() => {
    if (selectedOrder) {
      if(selectedOrder.isReadOnly) {
        setShowHistoryPlanta(true);
      } else {
        setShowHistoryPlanta(false); 
        setShowHistoryCalidad(false); 
        setShowHistoryEntrega(false);
        setTempTransferAreas([]);
        setTempTransferDate(getLocalYYYYMMDD(new Date()));
        setTempShiftActivity(CONFIG_PROCESOS[selectedOrder.areaActual]?.[0] || "");
        setTempOperario(""); setShiftNoteText(""); setTempPhoto(null);
        setCalidadState("APROBADO"); setCalidadInspector(""); setCalidadNota(""); setCalidadPhoto(null);
        setTransferNota(""); setTransferPhoto(null);
        setTempAssignedPersonnel({});
      }
    }
  }, [selectedOrder]);

  const fillFormWithResult = (result, fillFn) => fillFormWithResultWrapper(result, fillFn);

  // Búsqueda real en Supabase (tabla ribisoft_pedidos) para la pestaña "Buscar en Base de Datos".
  // Antes recibía el evento del clic como único argumento y descartaba el resultado,
  // por eso el botón no hacía nada visible. Devuelve los resultados para que el modal
  // pueda rellenar su formulario controlado cuando hay una sola coincidencia.
  const doExcelSearch = async () => {
    setExcelSearchLoading(true); setExcelSearchError(""); setExcelSearchSuccess("");
    setSearchResults([]); setShowSearchSelector(false);
    try {
      const { success, results, error } = await executeExcelSearch(excelSearchPedido, excelSearchArticulo);
      if (!success) {
        setExcelSearchError(error || "ERROR DESCONOCIDO EN LA BÚSQUEDA.");
        return [];
      }
      if (results.length > 1) {
        setSearchResults(results);
        setShowSearchSelector(true);
        setExcelSearchSuccess(`💡 Se encontraron ${results.length} coincidencias. Selecciona la correcta abajo.`);
      }
      return results;
    } finally {
      setExcelSearchLoading(false);
    }
  };





  const deleteAlert = (alertId) => {
      const newAlerts = coordinationAlerts.filter(a => a?.id !== alertId);
      setCoordinationAlerts(newAlerts);
      syncAlertToSupabase({ id: alertId }, true);
  };

  const updateAlertDate = (alertId, newDate) => {
      if (!newDate) return;
      let alertToUpdate = null;
      const updatedAlerts = coordinationAlerts.map(a => {
          if (a.id === alertId) { alertToUpdate = { ...a, fechaEntrega: newDate }; return alertToUpdate; }
          return a;
      });
      setCoordinationAlerts(updatedAlerts);
      if (alertToUpdate) syncAlertToSupabase(alertToUpdate);

      const alertObj = coordinationAlerts.find(a => a.id === alertId);
      if (alertObj) {
          const targetPedUpper = (alertObj.pedidoNum || "").toUpperCase();
          const affectedOrders = [];
          const updatedOrders = orders.map(o => {
              if ((o.pedidoNum || "").toUpperCase() === targetPedUpper) {
                  const updated = { ...o, fechaEntregaPrometida: newDate };
                  affectedOrders.push(updated);
                  return updated;
              }
              return o;
          });
          setOrders(updatedOrders);
          if (affectedOrders.length > 0) {
              if (syncOrdersBatchToSupabase) syncOrdersBatchToSupabase(affectedOrders);
              else affectedOrders.forEach(o => syncOrderToSupabase(o));
          }
      }
  };

  const createOrder = (e) => {
    e.preventDefault();
    const form = e.target;
    const pedCheck = validatePlantSubmissionText(form.pedidoNum.value || "", { fieldLabel: 'Número de Pedido', maxLength: 40, allowNewlines: false, uppercase: true, required: true });
    const codCheck = validatePlantSubmissionText(form.codArticulo.value || "", { fieldLabel: 'Código Artículo', maxLength: 50, allowNewlines: false, uppercase: true });
    const nomCheck = validatePlantSubmissionText(form.nombre.value || "", { fieldLabel: 'Descripción', maxLength: 250, allowNewlines: false, uppercase: true, required: true });
    const cliCheck = validatePlantSubmissionText(form.cliente.value || "", { fieldLabel: 'Cliente', maxLength: 150, allowNewlines: false, uppercase: true, required: true });
    const reqCheck = validatePlantSubmissionText(form.requisicion?.value || "", { fieldLabel: 'Requisición', maxLength: 80, allowNewlines: false, uppercase: true });
    const acabCheck = validatePlantSubmissionText(form.acabado?.value || "", { fieldLabel: 'Acabado', maxLength: 150, allowNewlines: false, uppercase: true });
    const opCheck = validatePlantSubmissionText(form.ordenProduccion?.value || "", { fieldLabel: 'Orden Producción', maxLength: 80, allowNewlines: false, uppercase: true });
    const entCheck = validatePlantSubmissionText(form.entregaPersona?.value || "S/N", { fieldLabel: 'Entrega', maxLength: 80, allowNewlines: false, uppercase: true, fallback: 'S/N' });
    const recCheck = validatePlantSubmissionText(form.recibePersona?.value || "S/N", { fieldLabel: 'Recibe', maxLength: 80, allowNewlines: false, uppercase: true, fallback: 'S/N' });

    const firstInvalid = [pedCheck, codCheck, nomCheck, cliCheck, reqCheck, acabCheck, opCheck, entCheck, recCheck].find(c => !c.valid);
    if (firstInvalid) {
      setDuplicateError(firstInvalid.error);
      return;
    }

    const pedNum = pedCheck.value;
    const codArt = codCheck.value;
    const areaIni = form.areaRecibe.value;
    
    setDuplicateError("");
    const isDuplicate = orders.some(o => (o?.pedidoNum || "").toUpperCase() === pedNum && (o?.codArticulo || "").toUpperCase() === codArt && o.estadoInterno !== 'DESPACHADO');
    if (isDuplicate) {
        setDuplicateError(`El artículo ${codArt} del pedido ${pedNum} ya se encuentra activo en producción.`);
        return;
    }

    const existingAlert = coordinationAlerts.find(a => (a?.pedidoNum || "").toUpperCase() === pedNum);
    
    const generateUUID = () => crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16); });

    const isNeutralArea = !areaIni || areaIni === 'Área de Consulta General' || areaIni === 'Área Neutra / Backlog' || areaIni === 'AREA_NEUTRA';
    const targetAreaIni = areaIni || 'Área de Consulta General';
    const newId = generateUUID();
    const newOrder = {
      id: newId,
      pedidoNum: pedNum,
      codArticulo: codArt,
      qr_plano_payload: buildProductBlueprintQrPayload({
        id: newId,
        pedidoNum: pedNum,
        codArticulo: codArt
      }),
      nombre: nomCheck.value,
      cantidad: Number(form.cantidad.value) || 1,
      cliente: cliCheck.value,
      area: isNeutralArea ? 'AREA_NEUTRA' : targetAreaIni,
      areaActual: targetAreaIni,
      estado: isNeutralArea ? 'PENDIENTE_INGENIERIA' : (CONFIG_PROCESOS[targetAreaIni]?.[0] || "En Espera"),
      estadoInterno: isNeutralArea ? 'PENDIENTE_INGENIERIA' : (CONFIG_PROCESOS[targetAreaIni]?.[0] || "En Espera"),
      prioridad: existingAlert ? 'ALTA' : 'NORMAL',
      fechaIngresoArea: new Date().toISOString(), 
      fechaEntregaPrometida: existingAlert ? existingAlert.fechaEntrega : (form.fechaEntrega?.value || null),
      requisicion: reqCheck.value,
      acabado: acabCheck.value,
      ordenProduccion: opCheck.value,
      bitacoraTurnos: [],
      bitacoraCalidad: [],
      historial: [{
          fecha: new Date().toISOString(),
          accion: `Ingreso Inicial en ${targetAreaIni}`,
          entrega: entCheck.value,
          recibe: recCheck.value
      }]
    };
    
    const newOrdersList = [...orders, newOrder];
    setOrders(newOrdersList); 
    syncOrderToSupabase(newOrder);
    setShowAddModal(false);
  };

  const createBulkOrders = (productsToLoad, areaIni, entregaPersona, recibePersona) => {
    setDuplicateError("");
    const generateUUID = () => crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16); });
    
    const newOrders = [];
    let skippedCount = 0;

    for (const res of productsToLoad) {
      const pedNum = (res.pedido || "").trim().toUpperCase();
      const codArt = (res.articulo || "").trim().toUpperCase();
      const prodNombre = (res.nombre || "").trim().toUpperCase();
      
      const matchesExisting = (o) => {
        if ((o?.pedidoNum || "").toUpperCase() !== pedNum) return false;
        const oCod = (o?.codArticulo || "").trim().toUpperCase();
        const oNom = (o?.nombre || "").trim().toUpperCase();
        if (codArt && oCod) return oCod === codArt;
        return Boolean(prodNombre && oNom === prodNombre);
      };

      const isDuplicate =
        orders.some(o => matchesExisting(o) && o.estadoInterno !== 'DESPACHADO') ||
        newOrders.some(o => matchesExisting(o));
      
      if (isDuplicate) {
        skippedCount++;
        continue;
      }

      const existingAlert = coordinationAlerts.find(a => (a?.pedidoNum || "").toUpperCase() === pedNum);

      const isNeutralArea = !areaIni || areaIni === 'Área de Consulta General' || areaIni === 'Área Neutra / Backlog' || areaIni === 'AREA_NEUTRA';
      const targetAreaIni = areaIni || 'Área de Consulta General';
      const newId = generateUUID();
      const newOrder = {
        id: newId,
        pedidoNum: pedNum,
        codArticulo: codArt,
        codigo_item: codArt,
        qr_plano_payload: buildProductBlueprintQrPayload({
          id: newId,
          pedidoNum: pedNum,
          codArticulo: codArt
        }),
        nombre: (res.nombre || "").trim().toUpperCase(),
        cantidad: Number(res.cantidad) || 1,
        cliente: (res.cliente || "").trim().toUpperCase(),
        area: isNeutralArea ? 'AREA_NEUTRA' : targetAreaIni,
        areaActual: targetAreaIni,
        estado: isNeutralArea ? 'PENDIENTE_INGENIERIA' : (CONFIG_PROCESOS[targetAreaIni]?.[0] || "En Espera"),
        estadoInterno: isNeutralArea ? 'PENDIENTE_INGENIERIA' : (CONFIG_PROCESOS[targetAreaIni]?.[0] || "En Espera"),
        prioridad: existingAlert ? 'ALTA' : 'NORMAL',
        fechaIngresoArea: new Date().toISOString(), 
        fechaEntregaPrometida: existingAlert ? existingAlert.fechaEntrega : null,
        dim_1: res.dim_1 ?? null,
        dim_2: res.dim_2 ?? null,
        dim_3: res.dim_3 ?? null,
        acabado_1: res.acabado_1 ?? null,
        acabado_2: res.acabado_2 ?? null,
        acabado_3: res.acabado_3 ?? null,
        caracteristicas: res.caracteristicas ?? null,
        programador: res.programador ?? null,
        nombre_proyecto: res.proyecto ?? null,
        categoria: res.categoria ?? null,
        notas: res.notas ?? null,
        observaciones_erp: res.observaciones_erp ?? null,
        bitacoraTurnos: [],
        bitacoraCalidad: [],
        historial: [{
            fecha: new Date().toISOString(),
            accion: `Ingreso Masivo en ${targetAreaIni}`,
            entrega: (entregaPersona || "S/N").toUpperCase(),
            recibe: (recibePersona || "S/N").toUpperCase()
        }]
      };
      newOrders.push(newOrder);
    }

    if (newOrders.length === 0 && skippedCount > 0) {
      setDuplicateError(`Todos los productos seleccionados ya se encontraban activos en producción.`);
      return;
    }

    const newOrdersList = [...orders, ...newOrders];
    setOrders(newOrdersList);
    if (syncOrdersBatchToSupabase) {
      syncOrdersBatchToSupabase(newOrders);
    } else {
      newOrders.forEach(o => syncOrderToSupabase(o));
    }
    setShowAddModal(false);
    setExcelSearchSuccess(`✅ ${newOrders.length} productos cargados exitosamente. ${skippedCount > 0 ? `(${skippedCount} omitidos por estar duplicados)` : ''}`);
    setTimeout(() => setExcelSearchSuccess(""), 5000);
  };

  const addShiftNote = (isTerminadoFlag = null) => {
    if (!selectedOrder) return;
    const opCheck = validatePlantSubmissionText(tempOperario, {
      fieldLabel: 'nombre del operario',
      maxLength: 80,
      allowNewlines: false
    });
    if (!opCheck.valid) { alert(opCheck.error); return; }

    const noteCheck = validatePlantSubmissionText(shiftNoteText, {
      fieldLabel: 'nota de avance de planta',
      maxLength: 600,
      allowNewlines: true
    });
    if (!noteCheck.valid) { alert(noteCheck.error); return; }

    const safeActivity = sanitizePlantText(tempShiftActivity, { maxLength: 100, allowNewlines: false });
    const newNote = sanitizeShiftNoteEntry({
      id: Date.now(),
      area: selectedOrder.areaActual,
      supervisor: supervisorProfile?.name || "S/N",
      operario: opCheck.value || "S/N",
      actividad: safeActivity,
      nota: noteCheck.value || "Sin novedades",
      foto: tempPhoto,
      fecha: new Date().toISOString()
    });
    const updatedOrder = { ...selectedOrder, estadoInterno: safeActivity, bitacoraTurnos: [...(selectedOrder.bitacoraTurnos || []), newNote] };
    if (typeof isTerminadoFlag === 'boolean') {
      updatedOrder.isTerminado = isTerminadoFlag;
    }
    const newOrdersList = orders.map(o => o?.id === selectedOrder.id ? updatedOrder : o);
    setOrders(newOrdersList); setSelectedOrder(updatedOrder); syncOrderToSupabase(updatedOrder);
    setShiftNoteText(""); setTempPhoto(null);
  };

  const addQualityNote = () => {
    if (!selectedOrder) return;
    const inspCheck = validatePlantSubmissionText(calidadInspector, {
      fieldLabel: 'nombre del inspector',
      maxLength: 80,
      allowNewlines: false
    });
    if (!inspCheck.valid) { alert(inspCheck.error); return; }

    const obsCheck = validatePlantSubmissionText(calidadNota, {
      fieldLabel: 'observación de calidad',
      maxLength: 600,
      allowNewlines: true
    });
    if (!obsCheck.valid) { alert(obsCheck.error); return; }

    const newNote = sanitizeQualityNoteEntry({
      id: Date.now(),
      area: selectedOrder.areaActual,
      supervisor: supervisorProfile?.name || "S/N",
      inspector: inspCheck.value || "S/N",
      estado: calidadState,
      observacion: obsCheck.value || "Sin observaciones",
      foto: calidadPhoto,
      fecha: new Date().toISOString()
    });
    const updatedOrder = { ...selectedOrder, bitacoraCalidad: [...(selectedOrder.bitacoraCalidad || []), newNote] };
    const newOrdersList = orders.map(o => o?.id === selectedOrder.id ? updatedOrder : o);
    setOrders(newOrdersList); setSelectedOrder(updatedOrder); syncOrderToSupabase(updatedOrder);
    setCalidadNota(""); setCalidadPhoto(null);
  };

  
  const handleBulkShiftNote = (ids, isTerminadoFlag = null) => {
      if (!ids || ids.length === 0) return;
      const opCheck = validatePlantSubmissionText(tempOperario, {
        fieldLabel: 'nombre del operario',
        maxLength: 80,
        allowNewlines: false
      });
      if (!opCheck.valid) { alert(opCheck.error); return; }

      const noteCheck = validatePlantSubmissionText(shiftNoteText, {
        fieldLabel: 'nota de avance masivo',
        maxLength: 600,
        allowNewlines: true
      });
      if (!noteCheck.valid) { alert(noteCheck.error); return; }

      const safeActivity = sanitizePlantText(tempShiftActivity, { maxLength: 100, allowNewlines: false });
      let newOrdersList = [...orders];
      const newNoteBase = {
        supervisor: supervisorProfile?.name || "S/N",
        operario: opCheck.value || "S/N",
        actividad: safeActivity,
        nota: noteCheck.value || "Sin novedades",
        foto: tempPhoto,
        fecha: new Date().toISOString()
      };

      const ordersToSync = [];
      ids.forEach((id, index) => {
          const order = newOrdersList.find(o => o?.id === id);
          if(order) {
            const newNote = sanitizeShiftNoteEntry({ ...newNoteBase, area: order.areaActual, id: Date.now() + index });
            const updatedOrder = { ...order, estadoInterno: safeActivity, bitacoraTurnos: [...(order.bitacoraTurnos || []), newNote] };
            if (typeof isTerminadoFlag === 'boolean') {
              updatedOrder.isTerminado = isTerminadoFlag;
            }
            newOrdersList = newOrdersList.map(o => o?.id === id ? updatedOrder : o);
            ordersToSync.push(updatedOrder);
          }
      });
      setOrders(newOrdersList);
      if (ordersToSync.length > 0) {
        if (syncOrdersBatchToSupabase) syncOrdersBatchToSupabase(ordersToSync);
        else ordersToSync.forEach(o => syncOrderToSupabase(o));
      }
      setShiftNoteText(""); setTempPhoto(null);
      setShowBulkModal(false);
      setSelectedBulkOrders([]);
  };

  const handleBulkQualityNote = (ids) => {
      if (!ids || ids.length === 0) return;
      const inspCheck = validatePlantSubmissionText(calidadInspector, {
        fieldLabel: 'nombre del inspector',
        maxLength: 80,
        allowNewlines: false
      });
      if (!inspCheck.valid) { alert(inspCheck.error); return; }

      const obsCheck = validatePlantSubmissionText(calidadNota, {
        fieldLabel: 'observación de calidad',
        maxLength: 600,
        allowNewlines: true
      });
      if (!obsCheck.valid) { alert(obsCheck.error); return; }

      let newOrdersList = [...orders];
      const newNoteBase = {
        supervisor: supervisorProfile?.name || "S/N",
        inspector: inspCheck.value || "S/N",
        estado: calidadState,
        observacion: obsCheck.value || "Sin observaciones",
        foto: calidadPhoto,
        fecha: new Date().toISOString()
      };

      const ordersToSync = [];
      ids.forEach((id, index) => {
          const order = newOrdersList.find(o => o?.id === id);
          if(order) {
            const newNote = sanitizeQualityNoteEntry({ ...newNoteBase, area: order.areaActual, id: Date.now() + index });
            const updatedOrder = { ...order, bitacoraCalidad: [...(order.bitacoraCalidad || []), newNote] };
            newOrdersList = newOrdersList.map(o => o?.id === id ? updatedOrder : o);
            ordersToSync.push(updatedOrder);
          }
      });
      setOrders(newOrdersList);
      if (ordersToSync.length > 0) {
        if (syncOrdersBatchToSupabase) syncOrdersBatchToSupabase(ordersToSync);
        else ordersToSync.forEach(o => syncOrderToSupabase(o));
      }
      setCalidadNota(""); setCalidadPhoto(null);
      setShowBulkModal(false);
      setSelectedBulkOrders([]);
  };

    const updateTransfer = async (id, areas, date, operario, _, isPartial, partialQty, logisticaData = null) => {
    try {
        const ids = Array.isArray(id) ? id : [id];
        const { updatedOrders, updatedAlerts, ordersToSync, alertsToSync } = executeTransfer(ids, {
            orders,
            coordinationAlerts,
            supervisorName: operario || supervisorProfile?.name || 'Desconocido',
            areas: Array.isArray(areas) ? areas : [areas],
            date: date || new Date().toISOString(),
            entrega: operario || supervisorProfile?.name || 'Desconocido',
            recibe: '',
            isPartial: isPartial,
            partialQty: partialQty,
            tempAssignedPersonnel,
            transferNota,
            transferPhoto,
            logisticaData
        });

        if (updatedOrders) setOrders(updatedOrders);
        if (updatedAlerts) setCoordinationAlerts(updatedAlerts);
        
        if (ordersToSync?.length > 0) {
          if (syncOrdersBatchToSupabase) await syncOrdersBatchToSupabase(ordersToSync);
          else for (const o of ordersToSync) await syncOrderToSupabase(o);
        }
        if (alertsToSync?.length > 0) {
          if (syncAlertsBatchToSupabase) await syncAlertsBatchToSupabase(alertsToSync);
          else for (const a of alertsToSync) await syncAlertToSupabase(a);
        }
        
        setTempAssignedPersonnel({});
        setTransferNota('');
        setTransferPhoto(null);
        setShowTransferSuccessModal(true);
        return true;
    } catch (err) {
        alert('Error en transferencia: ' + err.message);
        return false;
    }
  };


  const handleFinalDispatch = async (ids, dispatchPayload) => {
    try {
      const { updatedOrders, updatedAlerts, ordersToSync, alertsToSync } = executeDispatch(ids, {
        orders,
        coordinationAlerts,
        supervisorName: dispatchPayload.supervisor || supervisorProfile?.name || 'Desconocido',
        date: dispatchPayload.date || new Date().toISOString(),
        logisticaData: dispatchPayload.logisticaData,
        nota: dispatchPayload.nota,
        foto: dispatchPayload.foto
      });

      if (updatedOrders) setOrders(updatedOrders);
      if (updatedAlerts) setCoordinationAlerts(updatedAlerts);

      if (ordersToSync?.length > 0) {
        if (syncOrdersBatchToSupabase) await syncOrdersBatchToSupabase(ordersToSync);
        else for (const o of ordersToSync) await syncOrderToSupabase(o);
      }
      if (alertsToSync?.length > 0) {
        if (syncAlertsBatchToSupabase) await syncAlertsBatchToSupabase(alertsToSync);
        else for (const a of alertsToSync) await syncAlertToSupabase(a);
      }

      // Actualizar trazabilidad de bultos entregados en `packingLists` y `despachos_logistica`
      try {
        const idsSet = new Set(Array.isArray(ids) ? ids : [ids]);
        const dispatchedOrdersList = (updatedOrders || orders || []).filter((o) => o && idsSet.has(o.id));
        const affectedPedidos = new Set(
          dispatchedOrdersList.map((o) => String(o.pedidoNum || '').trim().toUpperCase()).filter(Boolean)
        );
        const nowIso = dispatchPayload.dispatchedAtIso || new Date().toISOString();
        const dispatchedBy = dispatchPayload.supervisor || supervisorProfile?.name || 'DESPACHOS';
        const updatedListsToSync = [];

        if (affectedPedidos.size > 0 && Array.isArray(packingLists) && packingLists.length > 0) {
          const nextPackingLists = packingLists.map((list) => {
            const pedKey = String(list?.pedidoNum || '').trim().toUpperCase();
            if (!affectedPedidos.has(pedKey)) return list;

            let touched = false;
            const nextPkgs = (list.packages || []).map((pkg) => {
              const items = Array.isArray(pkg.items) ? pkg.items : [];
              const pkgMatchesOrder =
                items.some((it) => idsSet.has(it?.orderId)) ||
                (Array.isArray(dispatchPayload.packageKeys) &&
                  dispatchPayload.packageKeys.includes(`${pedKey}__${pkg.id || pkg.consecutivo}`));

              if (!pkgMatchesOrder && dispatchedOrdersList.length < (orders || []).filter((o) => String(o?.pedidoNum || '').trim().toUpperCase() === pedKey).length) {
                return pkg;
              }
              touched = true;
              return {
                ...pkg,
                entregadoADespachos: true,
                estado_bulto: 'DESPACHADO',
                recibido_despachos_at: pkg.recibido_despachos_at || nowIso,
                recibido_despachos_por_nombre: pkg.recibido_despachos_por_nombre || pkg.recibido_despachos_por || dispatchedBy,
                recibido_despachos_por: pkg.recibido_despachos_por || dispatchedBy,
                recibido_despachos_obs: pkg.recibido_despachos_obs || 'Recepción verificada en despacho final',
                despachado_at: nowIso,
                despachado_por: dispatchedBy,
                datos_logistica: dispatchPayload.logisticaData || pkg.datos_logistica || null
              };
            });

            if (!touched) return list;
            const nextList = {
              ...list,
              actualizadoEn: nowIso,
              packages: nextPkgs
            };
            updatedListsToSync.push(nextList);
            return nextList;
          });

          if (updatedListsToSync.length > 0) {
            setPackingLists(nextPackingLists);
            if (syncPackingListsBatchToSupabase) {
              await syncPackingListsBatchToSupabase(updatedListsToSync);
            }
            const auditDS = buildDispatchPackagesDataset(updatedListsToSync, updatedOrders || orders);
            const dispatchedAuditRows = auditDS.allDeliveredPackages.filter(
              (p) => affectedPedidos.has(p.pedidoNum) && p.estadoEfectivo === 'DESPACHADO'
            );
            if (dispatchedAuditRows.length > 0) {
              await syncDispatchPackagesAuditToSupabase(dispatchedAuditRows, Boolean(supervisorProfile));
            }
          }
        }
      } catch (auditErr) {
        console.warn('Aviso actualizando trazabilidad de bultos tras despacho:', auditErr);
      }

      if (selectedOrder && ids.includes(selectedOrder.id)) {
        setSelectedOrder(null);
      }
    } catch (err) {
      console.error("Error al registrar despacho:", err);
      alert('Error al registrar despacho: ' + err.message);
    }
  };

  const handleBulkTransfer = async (ids, areas, date, operario, _, isPartial, partialQty, logisticaData = null) => {
    return await updateTransfer(ids, areas, date, operario, _, isPartial, partialQty, logisticaData);
  };

  const handleDismissTransferSuccess = () => {
    setShowTransferSuccessModal(false);
    setShowBulkModal(false);
    setSelectedOrder(null);
    setSelectedBulkOrders([]);
    setTempTransferAreas([]);
    setTempAssignedPersonnel({});
    setTransferNota('');
    setTransferPhoto(null);
    if (setTempIsPartial) setTempIsPartial(false);
    if (setOpenSection) setOpenSection(null);
  };

  const processReception = async (pedidoNum, isTotal = true, receptionName, receptionNotes, tempPhoto) => {
    try {
        const ids = Array.isArray(pedidoNum) ? pedidoNum : [pedidoNum];
        const { updatedOrders, updatedAlerts, ordersToSync, alertsToSync } = executeReception(ids, {
            orders,
            coordinationAlerts,
            supervisorName: supervisorProfile?.name || 'Desconocido',
            accepted: isTotal,
            receptionName: receptionName || supervisorProfile?.name || 'Desconocido',
            notes: receptionNotes || '',
            photo: tempPhoto || null
        });

        if (updatedOrders) setOrders(updatedOrders);
        if (updatedAlerts) setCoordinationAlerts(updatedAlerts);
        
        if (ordersToSync?.length > 0) {
          if (syncOrdersBatchToSupabase) await syncOrdersBatchToSupabase(ordersToSync);
          else for (const o of ordersToSync) await syncOrderToSupabase(o);
        }
        if (alertsToSync?.length > 0) {
          if (syncAlertsBatchToSupabase) await syncAlertsBatchToSupabase(alertsToSync);
          else for (const a of alertsToSync) await syncAlertToSupabase(a);
        }
    } catch (err) {
        alert('Error en recepción: ' + err.message);
    }
  };

  const processBulkReception = async (pedidos, isTotal = true, receptionName, receptionNotes, tempPhoto) => {
    await processReception(pedidos, isTotal, receptionName, receptionNotes, tempPhoto);
  };

  const addItemToCoordList = () => {
    if (!inputManualPedido || !inputManualFecha || !inputManualCliente) return;
    const pedCheck = validatePlantSubmissionText(inputManualPedido, {
      fieldLabel: 'número de pedido',
      maxLength: 60,
      allowNewlines: false,
      required: true
    });
    if (!pedCheck.valid) { alert(pedCheck.error); return; }

    const cliCheck = validatePlantSubmissionText(inputManualCliente, {
      fieldLabel: 'nombre del cliente',
      maxLength: 140,
      allowNewlines: false,
      required: true
    });
    if (!cliCheck.valid) { alert(cliCheck.error); return; }

    const detCheck = validatePlantSubmissionText(inputManualDetalle, {
      fieldLabel: 'detalle de coordinación',
      maxLength: 600,
      allowNewlines: true
    });
    if (!detCheck.valid) { alert(detCheck.error); return; }

    const generateUUID = () => crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16); });
    const newItem = {
      id: generateUUID(),
      pedidoNum: pedCheck.value.toUpperCase(),
      cliente: cliCheck.value.toUpperCase(),
      fechaEntrega: sanitizePlantText(inputManualFecha, { maxLength: 40, allowNewlines: false }),
      detalle: detCheck.value,
      creadoEn: new Date().toISOString()
    };
    setCoordList([...coordList, newItem]);
    setInputManualPedido(""); setInputManualCliente(""); setInputManualDetalle("");
  };

  const saveBatchCoordination = () => {
    const newAlerts = [...coordinationAlerts, ...coordList];
    setCoordinationAlerts(newAlerts);
    if (syncAlertsBatchToSupabase) syncAlertsBatchToSupabase(coordList);
    else coordList.forEach(a => syncAlertToSupabase(a));
    
    let updatedOrders = [...orders];
    coordList.forEach(item => {
        updatedOrders = updatedOrders.map(o => (o?.pedidoNum || "").toUpperCase() === item.pedidoNum ? { ...o, prioridad: 'ALTA', fechaEntregaPrometida: item.fechaEntrega } : o);
    });
    setOrders(updatedOrders);
    const affectedOrders = updatedOrders.filter(o => coordList.some(c => c.pedidoNum === o.pedidoNum));
    if (affectedOrders.length > 0) {
      if (syncOrdersBatchToSupabase) syncOrdersBatchToSupabase(affectedOrders);
      else affectedOrders.forEach(o => syncOrderToSupabase(o));
    }
    
    setCoordList([]); setShowCoordinationModal(false);

    // Sincronizar automáticamente al Área Neutra si alguno de los pedidos coordinados corresponde a Noviembre 2026 en adelante o 2027
    setTimeout(() => {
      syncNov2026And2027OrdersToNeutralArea({
        currentOrders: updatedOrders,
        currentAlerts: newAlerts,
        silent: false,
        onComplete: (newOrUpdatedMap) => {
          setOrders((prev) => {
            const byId = new Map((prev || []).map((o) => [o.id, o]));
            for (const [id, ord] of newOrUpdatedMap.entries()) {
              byId.set(id, ord);
            }
            return Array.from(byId.values());
          });
        }
      });
    }, 400);
  };

  // Sincronización del Área Neutra (Nov 2026 / 2027):
  // Se ejecuta únicamente bajo demanda (al guardar coordinación comercial o desde el botón manual en Área Neutra)
  // para evitar full-table scans masivos (~51k filas) en cada inicio de sesión.

  const shareToWhatsApp = (type, savedLog = null) => {
    if (!selectedOrder) return;
    
    let text = `🏢 *CDI EXHIBICIONES | REPORTE OFICIAL* 🏢\n`;
    text += `━━━━━━━━━━━━━━━━━━━━━━\n`;
    text += `📦 *PEDIDO:* ${selectedOrder.pedidoNum || 'S/N'}\n`;
    text += `🏷️ *CÓDIGO:* ${selectedOrder.codArticulo || 'S/N'}\n`;
    text += `🛋️ *PRODUCTO:* ${selectedOrder.nombre || 'S/N'}\n`;
    text += `🏢 *CLIENTE:* ${selectedOrder.cliente || 'S/N'}\n`;
    text += `━━━━━━━━━━━━━━━━━━━━━━\n\n`;

    if (type === 'tech') {
        const log = savedLog || { supervisor: supervisorProfile?.name, operario: tempOperario, actividad: tempShiftActivity, nota: shiftNoteText };
        text += `🏭 *AVANCE DE PRODUCCIÓN*\n`;
        text += `🔹 *Fase / Actividad:* ${log.actividad}\n`;
        text += `👷 *Operario Asignado:* ${log.operario}\n`;
        text += `📝 *Novedades / Faltantes:* _${log.nota || 'Sin novedades'}_\n`;
        text += `👨‍💼 *Supervisa:* ${log.supervisor}\n`;
    } else if (type === 'trazabilidad') {
        text += `🔄 *ACTA DE ENTREGA DE SECCIÓN*\n`;
        text += `🔹 *Movimiento:* ${savedLog.accion}\n`;
        text += `📤 *Entrega:* ${savedLog.entrega}\n`;
        text += `📥 *Recibe:* ${savedLog.recibe}\n`;
        text += `👨‍💼 *Supervisa:* ${savedLog.supervisor || supervisorProfile?.name || 'S/N'}\n`;
        text += `📝 *Observaciones:* _${savedLog.nota || 'Sin observaciones'}_\n`;
    } else if (type === 'calidad') {
        const log = savedLog || { estado: calidadState, inspector: calidadInspector, observacion: calidadNota, supervisor: supervisorProfile?.name };
        const iconoEstado = log.estado === 'APROBADO' ? '✅' : log.estado === 'RETRABAJO' ? '⚠️' : '❌';
        text += `🔍 *INSPECCIÓN DE CALIDAD*\n`;
        text += `${iconoEstado} *DICTAMEN:* *${log.estado}*\n`;
        text += `🕵️ *Inspector:* ${log.inspector}\n`;
        text += `👨‍💼 *Supervisa:* ${log.supervisor}\n`;
        text += `📝 *Observaciones:* _${log.observacion || 'Ninguna'}_\n`;
    }

    text += `\n⏱️ _Reporte generado: ${new Date().toLocaleString('es-CO')}_\n`;
    text += `📱 *Sistema CDI Planta*`;

    const url = `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
    window.open(url, 'whatsapp_cdi_tab');
  };

  const generateShiftReport = () => {
    if (!repSupervisor || !repDateStart || !repTimeStart || !repDateEnd || !repTimeEnd) return;
    let entries = [];
    
    // Parsear fechas de inicio y fin para filtrado
    const startDateTime = new Date(`${repDateStart}T${repTimeStart}:00`).getTime();
    const endDateTime = new Date(`${repDateEnd}T${repTimeEnd}:00`).getTime();
    
    // Función para normalizar nombres y permitir búsquedas parciales (ignora mayúsculas y tildes)
    const normalizeName = (name) => name ? name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "") : "";
    
    const checkMatch = (savedName) => {
        if (repSupervisor === "TODOS") return true;
        const selParts = normalizeName(repSupervisor).split(" ").filter(p => p.trim() !== "");
        const savNorm = normalizeName(savedName);
        return selParts.every(part => savNorm.includes(part));
    };

    orders.forEach(order => {
      // Producción
      const tech = (order?.bitacoraTurnos || []).filter(n => {
        const t = new Date(n?.fecha).getTime();
        return t >= startDateTime && t <= endDateTime && checkMatch(n?.supervisor);
      });
      tech.forEach(n => entries.push({ ...n, area: order?.areaActual || 'DESCONOCIDA', type: 'PRODUCCIÓN', orderOC: order?.pedidoNum, codArticulo: order?.codArticulo, orderName: order?.nombre, time: new Date(n.fecha).toLocaleTimeString(), detail: `${n.actividad}: ${n.nota}`, person: `OP: ${n.operario}`, status: 'AVANCE' }));
      
      // Calidad
      const cal = (order?.bitacoraCalidad || []).filter(n => {
        const t = new Date(n?.fecha).getTime();
        return t >= startDateTime && t <= endDateTime && checkMatch(n?.supervisor);
      });
      cal.forEach(n => entries.push({ ...n, area: order?.areaActual || 'DESCONOCIDA', type: 'CALIDAD', orderOC: order?.pedidoNum, codArticulo: order?.codArticulo, orderName: order?.nombre, time: new Date(n.fecha).toLocaleTimeString(), detail: `Obs: ${n.observacion}`, person: `INSP: ${n.inspector}`, status: n.estado }));
      
      // Entregas (Trazabilidad)
      const mov = (order?.historial || []).filter(n => {
        const t = new Date(n?.fecha).getTime();
        return t >= startDateTime && t <= endDateTime && n?.accion?.includes('Entrega a') && checkMatch(n?.supervisor);
      });
      mov.forEach(n => entries.push({ ...n, area: order?.areaActual || 'DESCONOCIDA', type: 'TRASLADO', orderOC: order?.pedidoNum, codArticulo: order?.codArticulo, orderName: order?.nombre, time: new Date(n.fecha).toLocaleTimeString(), detail: `${n.accion} | Obs: ${n.nota || 'N/A'}`, person: `DE: ${n.entrega} A: ${n.recibe}`, status: 'ENTREGADO' }));
    });
    
    if(entries.length === 0) {
        alert("⚠️ No hay registros de actividades para este supervisor en el rango seleccionado.");
        return;
    }
    
    setGeneratedReportData(entries.sort((a,b) => new Date(a.fecha) - new Date(b.fecha)));
    setShowReportConfigModal(false); setShowReportPreviewModal(true);
  };

  const uniqueClients = React.useMemo(() => {
    const clients = orders.map(o => o?.cliente).filter(c => c && c.trim() !== "");
    return [...new Set(clients)].sort();
  }, [orders]);

  const alertsByPedidoMap = React.useMemo(
    () => buildAlertsByPedidoMap(coordinationAlerts),
    [coordinationAlerts]
  );

  const ordersByPedidoMap = React.useMemo(() => {
    const map = new Map();
    (orders || []).forEach(o => {
      if (!o) return;
      const key = String(o.pedidoNum || "S/N").trim();
      const arr = map.get(key);
      if (arr) {
        arr.push(o);
      } else {
        map.set(key, [o]);
      }
    });
    return map;
  }, [orders]);

  const handleSelectGroup = useCallback((pNum) => {
    setSelectedGroupPedido(pNum);
    setItemSearchTerm('');
  }, [setSelectedGroupPedido, setItemSearchTerm]);

  const handleSelectOrder = useCallback((ord) => {
    setSelectedOrder(ord);
  }, [setSelectedOrder]);

  const handleOpenMaterialsAlert = useCallback((materials) => {
    setActiveAlertMaterials(materials);
    setShowMaterialsAlertModal(true);
  }, [setActiveAlertMaterials, setShowMaterialsAlertModal]);

  const filteredOrders = React.useMemo(() => {
    const hasSearch = Boolean(searchTerm && searchTerm.trim());
    const filterUpper = clientFilter.toUpperCase();

    return orders.filter(o => {
      if (!o) return false;
      
      // Ocultar clones (bifurcaciones) que ya llegaron a áreas de convergencia
      if (o.master_id && ['Ensamble', 'Empaque', 'Despachos'].includes(o.areaActual)) {
          return false;
      }
      
      const matchSearch = !hasSearch || matchesFlexibleSearch(searchTerm, [
          o.pedidoNum,
          o.nombre,
          o.codArticulo,
          o.cliente,
          o.proyecto,
          o.areaActual,
          o.estadoInterno,
          o.categoria,
          o.programador
      ]);

      if (!matchSearch) return false;

      const matchClient = clientFilter === 'Todos' || String(o.cliente || "").toUpperCase().includes(filterUpper);
      if (!matchClient) return false;

      // DIRECTIVA 3: TODO ítem con estado 'DESPACHADO' debe ser EXCLUIDO de la vista de producción activa
      const isDespachado = o.estadoInterno === 'DESPACHADO';

      if (viewFilter === 'DESPACHADOS') {
        return isDespachado;
      }

      // Para cualquier otra vista (Producción activa, Atrasos, Cumplidos), excluir estrictamente DESPACHADO
      if (isDespachado) return false;

      // Mantener los pedidos del Área de Consulta General en su vista dedicada a menos que se filtre explícitamente esa área
      // o que el usuario esté consultando la vista de ATRASADOS (para no ocultar ítems vencidos que cuenta el badge superior)
      if (
        viewFilter !== 'ATRASADOS' &&
        areaFilter !== 'Área de Consulta General' &&
        areaFilter !== 'Área Neutra / Backlog' &&
        isOrderInNeutralBacklog(o, alertsByPedidoMap)
      ) {
        return false;
      }

      const matchArea = areaFilter === 'Todas' || 
                        areaFilter === 'Administrador / Todos' || 
                        o.areaActual === areaFilter || 
                        (Array.isArray(o.areas_compartidas) && o.areas_compartidas.includes(areaFilter)) ||
                        o.transferenciaPendiente?.haciaArea === areaFilter;
      if (!matchArea) return false;

      if (viewFilter === 'ATRASADOS') {
        return isOrderDelayed(o, alertsByPedidoMap);
      }
      if (viewFilter === 'CUMPLIDOS') {
        const effectiveDate = getOrderEffectiveDeliveryDate(o, alertsByPedidoMap);
        const dLeft = getDaysLeft(effectiveDate);
        return dLeft === null || dLeft >= 0;
      }
      return true;
    });
  }, [orders, searchTerm, areaFilter, clientFilter, viewFilter, alertsByPedidoMap]);

  const finalGroupedArray = React.useMemo(() => {
    const groupedOrders = filteredOrders.reduce((acc, order) => {
      if (!order) return acc;
      const pNum = order.pedidoNum || "S/N";
      
      const displayDate = getOrderEffectiveDeliveryDate(order, alertsByPedidoMap);
      if (!acc[pNum]) {
        acc[pNum] = { pedidoNum: pNum, cliente: order.cliente, fechaEntregaPrometida: displayDate, products: [] };
      } else if (!acc[pNum].fechaEntregaPrometida && displayDate) {
        acc[pNum].fechaEntregaPrometida = displayDate;
      }
      acc[pNum].products.push(order);
      return acc;
    }, {});

    const arr = Object.values(groupedOrders);

    if (sortBy === 'pedido_asc') {
      arr.sort((a, b) => String(a.pedidoNum).localeCompare(String(b.pedidoNum), undefined, {numeric: true}));
    } else if (sortBy === 'pedido_desc') {
      arr.sort((a, b) => String(b.pedidoNum).localeCompare(String(a.pedidoNum), undefined, {numeric: true}));
    } else if (sortBy === 'fecha_asc') {
      arr.sort((a, b) => {
        if (!a.fechaEntregaPrometida) return 1;
        if (!b.fechaEntregaPrometida) return -1;
        return new Date(a.fechaEntregaPrometida) - new Date(b.fechaEntregaPrometida);
      });
    } else if (sortBy === 'fecha_desc') {
      arr.sort((a, b) => {
        if (!a.fechaEntregaPrometida) return 1;
        if (!b.fechaEntregaPrometida) return -1;
        return new Date(b.fechaEntregaPrometida) - new Date(a.fechaEntregaPrometida);
      });
    }
    return arr;
  }, [filteredOrders, alertsByPedidoMap, sortBy]);

  const groupedArray = finalGroupedArray;
  const activeGroupObj = finalGroupedArray.find(g => g?.pedidoNum === selectedGroupPedido) || null;

  // Pagination logic
  // Avoid calling setState synchronously
  const prevFilters = useRef({ searchTerm, areaFilter, viewFilter, clientFilter, sortBy });
  useEffect(() => {
    if (
        prevFilters.current.searchTerm !== searchTerm ||
        prevFilters.current.areaFilter !== areaFilter ||
        prevFilters.current.viewFilter !== viewFilter ||
        prevFilters.current.clientFilter !== clientFilter ||
        prevFilters.current.sortBy !== sortBy
    ) {
        setCurrentPage(1);
        prevFilters.current = { searchTerm, areaFilter, viewFilter, clientFilter, sortBy };
    }
  }, [searchTerm, areaFilter, viewFilter, clientFilter, sortBy]);

  const itemsPerPage = 15;
  const totalPages = Math.ceil(finalGroupedArray.length / itemsPerPage) || 1;
  const paginatedGroups = finalGroupedArray.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  let gridColsClass = 'grid-cols-1 md:grid-cols-3';
  if (gridColumns === 2) gridColsClass = 'grid-cols-2 lg:grid-cols-3';
  if (gridColumns === 3) gridColsClass = 'grid-cols-3 lg:grid-cols-3';
  if (gridColumns === 4) gridColsClass = 'grid-cols-3 lg:grid-cols-4';
  if (gridColumns === 5) gridColsClass = 'grid-cols-3 lg:grid-cols-5';

  if (!supervisorProfile) return <LoginScreen />;

  return (
    <div className="min-h-screen font-sans pb-20 transition-colors duration-300 theme-bg-main" data-theme={appTheme}>
      
      <Suspense fallback={LazyInlineFallback}>
        <div className="sticky top-0 z-40 bg-[var(--color-base)] shadow-sm border-b theme-border">
          <Header />
          <FilterControls uniqueClients={uniqueClients} />
        </div>
        <Sidebar />

        <main id="main-content" className="w-full">
          {viewFilter === 'AREA_NEUTRA' ? (
            <NeutralAreaBacklogView />
          ) : viewFilter === 'DESPACHADOS' ? (
            <DispatchHistoryTable 
              filteredOrders={filteredOrders}
              groupedArray={groupedArray}
              paginatedGroups={paginatedGroups}
              gridColsClass={gridColsClass}
              totalPages={totalPages}
              currentPage={currentPage}
              setCurrentPage={setCurrentPage}
              onSelectGroup={handleSelectGroup}
              onSelectOrder={handleSelectOrder}
              ordersByPedidoMap={ordersByPedidoMap}
              viewFilter={viewFilter}
              areaFilter={areaFilter}
              inventoryReservations={inventoryReservations}
              onOpenMaterialsAlert={handleOpenMaterialsAlert}
            />
          ) : (
            <OrderGrid 
              gridColsClass={gridColsClass} 
              paginatedGroups={paginatedGroups} 
              groupedArray={groupedArray} 
              totalPages={totalPages} 
              currentPage={currentPage} 
              setCurrentPage={setCurrentPage}
              ordersByPedidoMap={ordersByPedidoMap}
              viewFilter={viewFilter}
              areaFilter={areaFilter}
              inventoryReservations={inventoryReservations}
              onOpenGroup={handleSelectGroup}
              onOpenMaterialsAlert={handleOpenMaterialsAlert}
            />
          )}
        </main>
      </Suspense>

      <Suspense fallback={LazyFallbackOverlay}>
        {Boolean(activeGroupObj) && (
          <GroupDetailsModal activeGroupObj={activeGroupObj} handleImageUpload={handleImageUpload} addShiftNote={addShiftNote} toggleMic={toggleMic} isListening={isListening} activeDictationTarget={activeDictationTarget} />
        )}

        {showRecetarioModal && <RecetarioModal />}
        {showReceptionModal && (
          <ReceptionModal processReception={processReception} processBulkReception={processBulkReception} />
        )}

        {showAddModal && (
          <AddOrderModal createOrder={createOrder} createBulkOrders={createBulkOrders} doExcelSearch={doExcelSearch} />
        )}

        {Boolean(selectedOrder) && (
          <OrderDetailsModal 
            handleImageUpload={handleImageUpload}
            addShiftNote={addShiftNote}
            addQualityNote={addQualityNote}
            updateTransfer={updateTransfer}
            shareToWhatsApp={shareToWhatsApp}
            toggleMic={toggleMic}
            isListening={isListening}
            activeDictationTarget={activeDictationTarget}
          />
        )}
        
        {showBulkModal && (
          <BulkOrderDetailsModal
            handleImageUpload={handleImageUpload}
            addShiftNote={(isTerminadoFlag) => handleBulkShiftNote(selectedBulkOrders.map(o => o.id), isTerminadoFlag)}
            addQualityNote={() => handleBulkQualityNote(selectedBulkOrders.map(o => o.id))}
            updateTransfer={handleBulkTransfer}
            toggleMic={toggleMic}
            isListening={isListening}
            activeDictationTarget={activeDictationTarget}
          />
        )}

        {showPlantPlannerModal && (
          <PlantPlannerModal 
            orders={orders} 
            setShowPlantPlannerModal={setShowPlantPlannerModal} 
            addItemToCoordList={addItemToCoordList}
            saveBatchCoordination={saveBatchCoordination}
            deleteAlert={deleteAlert}
          />
        )}

        {showPackingListsModal && (
          <PackingListsModal />
        )}

        {showDispatchReceptionModal && (
          <DispatchReceptionModal />
        )}

        {showEtpSupervisorModal && (
          <div className="fixed inset-0 bg-black/80 z-[100] flex items-center justify-center p-2 sm:p-4">
              <div className="w-full max-w-[96vw] xl:max-w-[92vw] max-h-[95vh] overflow-y-auto bg-slate-50 dark:bg-[#0f172a] rounded-3xl relative shadow-2xl">
                  <button onClick={() => setShowEtpSupervisorModal(false)} className="absolute top-4 right-4 z-50 p-2 bg-slate-200 dark:bg-slate-800 rounded-full hover:bg-slate-300 dark:hover:bg-slate-700 transition-colors">
                      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                  </button>
                  <div className="p-4">
                      <EtpSupervisorDashboard supervisorProfile={supervisorProfile} />
                  </div>
              </div>
          </div>
        )}

        
        {showDispatchModal && (
          <LogisticsDispatchModal 
            isOpen={showDispatchModal}
            orders={dispatchOrders}
            onClose={closeDispatchModal}
            onConfirm={async (payload) => {
              await handleFinalDispatch(payload.ids, payload);
              closeDispatchModal();
            }}
          />
        )}

        {showQualityModal && (
          <QualityDashboardModal 
              orders={orders} 
              coordinationAlerts={coordinationAlerts} 
              onClose={() => setShowQualityModal(false)} 
          />
        )}

        {showDashboardModal && (
          <AdvancedExecutiveDashboard 
              orders={orders} 
              coordinationAlerts={coordinationAlerts} 
              onClose={() => setShowDashboardModal(false)} 
          />
        )}

        {showDossierModal && (
          <DossierDashboard />
        )}

        {showTVMonitor && (
          <TVMonitorBoard 
              allOrders={orders} 
              coordinationAlerts={coordinationAlerts}
              onClose={() => setShowTVMonitor(false)} 
          />
        )}

        {showCoordinationModal && (
          <CoordinationModal addItemToCoordList={addItemToCoordList} saveBatchCoordination={saveBatchCoordination} />
        )}

        {showReportPreviewModal && <ReportPreviewModal />}

        {showQRScannerModal && <QRScannerModal />}

        {showCoordViewModal && <CoordViewModal deleteAlert={deleteAlert} />}

        {showReportConfigModal && (
          <ReportConfigModal 
            repSupervisor={repSupervisor} setRepSupervisor={setRepSupervisor}
            repDateStart={repDateStart} setRepDateStart={setRepDateStart}
            repTimeStart={repTimeStart} setRepTimeStart={setRepTimeStart}
            repDateEnd={repDateEnd} setRepDateEnd={setRepDateEnd}
            repTimeEnd={repTimeEnd} setRepTimeEnd={setRepTimeEnd}
            generateShiftReport={generateShiftReport}
            setShowReportConfigModal={setShowReportConfigModal}
          />
        )}

        

        {showMaterialsAlertModal && (
          <MaterialsAlertModal 
            activeAlertMaterials={activeAlertMaterials} 
            setShowMaterialsAlertModal={setShowMaterialsAlertModal} 
          />
        )}
      </Suspense>

      {/* MODAL DE CONFIRMACIÓN DE ENTREGA DE SECCIÓN Y CIERRE AUTOMÁTICO EN CASCADA */}
      {showTransferSuccessModal && (
        <div className="fixed inset-0 bg-slate-950/75 z-[260] flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-slate-900 border-2 border-emerald-500/60 rounded-3xl max-w-md w-full p-6 md:p-8 shadow-2xl text-center space-y-5 animate-in zoom-in-95 duration-200">
            <div className="w-16 h-16 rounded-2xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto shadow-inner">
              <CheckCircle className="w-10 h-10" strokeWidth={2.5} />
            </div>

            <div className="space-y-2">
              <h3 className="text-xl font-black uppercase tracking-tight text-slate-900 dark:text-white">
                Confirmación de Entrega
              </h3>
              <p className="text-sm md:text-base font-bold text-slate-600 dark:text-slate-300 leading-relaxed">
                Entrega registrada exitosamente. Los productos han sido enviados y se encuentran en espera de recepción/aprobación por parte de la sección de destino.
              </p>
            </div>

            <button
              type="button"
              autoFocus
              onClick={handleDismissTransferSuccess}
              className="w-full py-3.5 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-98 text-white font-black uppercase tracking-widest text-base shadow-lg shadow-emerald-600/25 transition-all cursor-pointer"
            >
              ACEPTAR
            </button>
          </div>
        </div>
      )}

    </div>
  );
}

export default function App() {
  // Interceptor para escaneo de Códigos QR con enlace web público (?cdi_doc=1)
  // Permite abrir directamente el documento oficial CDI y descargar el PDF sin iniciar sesión
  if (typeof window !== 'undefined' && window.location?.search?.includes('cdi_doc=1')) {
    return (
      <ErrorBoundary>
        <Suspense fallback={LazyInlineFallback}>
          <PublicPdfViewer />
        </Suspense>
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <AppContextProvider>
        <MainApp />
      </AppContextProvider>
    </ErrorBoundary>
  );
}
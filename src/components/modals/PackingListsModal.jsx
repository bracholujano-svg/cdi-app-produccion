import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  X,
  Package,
  Plus,
  QrCode,
  Printer,
  Trash2,
  CheckCircle,
  AlertTriangle,
  Search,
  Layers,
  ChevronDown,
  ChevronUp,
  FileText,
  FolderOpen,
  Eye,
  Calculator,
  ArrowRight,
  Truck,
  SplitSquareVertical,
  PackageCheck,
  History,
  MapPin,
  Clock,
  CheckCircle2,
  RotateCcw,
  AlertOctagon,
  Boxes
} from 'lucide-react';
import { useAppContext } from '../../context/AppContext';
import { generateQRMatrix } from '../../utils/qrGenerator';
import CDILogo from '../ui/CDILogo';
import {
  LABEL_PAGE_PRESETS,
  resolvePrintDimensions,
  buildPackingQRUrl,
  getNextPackingAndRemisionConsecutives
} from '../../utils/colorQrHelper';
import { buildCdiLogoHtml } from '../../utils/cdiLogo';
import { WindowControls, MinimizedWindowDock } from '../ui/WindowControls';
import { supabase } from '../../supabaseClient';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { matchesFlexibleSearch } from '../../utils/searchFilter';

/**
 * Normaliza el nombre de un área para comparaciones estrictas sin errores de tildes o espacios
 */
const normalizeArea = (areaStr) =>
  String(areaStr || '')
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

/**
 * Verifica estrictamente si una orden es elegible para ser listada como pendiente de empacar en el Módulo de Empaque:
 * - CONDICIÓN OBLIGATORIA: Su área actual debe ser estrictamente 'EMPAQUE'.
 * - EXCLUSIÓN TOTAL: Se excluye cualquier registro con estado 'DESPACHADO' / 'ENTREGADO'
 *   o que se encuentre en 'ENSAMBLE', 'PINTURA LÍQUIDA', 'PINTURA EN POLVO', 'EBANISTERÍA', 'DESPACHOS' u otra área.
 */
export const isOrderStrictlyInEmpaque = (orderObj) => {
  if (!orderObj || typeof orderObj !== 'object') return false;

  const area = normalizeArea(orderObj.areaActual);
  const estadoInterno = normalizeArea(orderObj.estadoInterno);
  const estadoGlobal = normalizeArea(orderObj.estadoGlobal);
  const status = normalizeArea(orderObj.status);

  if (
    area === 'DESPACHADO' ||
    area === 'DESPACHADOS' ||
    area === 'DESPACHOS' ||
    estadoInterno === 'DESPACHADO' ||
    estadoInterno === 'ENTREGADO' ||
    estadoGlobal === 'DESPACHADO' ||
    estadoGlobal === 'ENTREGADO' ||
    status === 'DESPACHADO'
  ) {
    return false;
  }

  return area === 'EMPAQUE';
};

/**
 * Verifica si una orden ya pasó por Empaque y se encuentra en Despachos o Despachado
 */
const isOrderInDespachosOrDispatched = (orderObj) => {
  if (!orderObj || typeof orderObj !== 'object') return false;
  const area = normalizeArea(orderObj.areaActual);
  const estadoInterno = normalizeArea(orderObj.estadoInterno);
  const estadoGlobal = normalizeArea(orderObj.estadoGlobal);
  return (
    area === 'DESPACHOS' ||
    area === 'DESPACHADO' ||
    area === 'DESPACHADOS' ||
    estadoInterno === 'DESPACHADO' ||
    estadoInterno === 'ENTREGADO' ||
    estadoGlobal === 'DESPACHADO' ||
    estadoGlobal === 'ENTREGADO' ||
    Boolean(orderObj.packingListCompletada)
  );
};

/**
 * Componente SVG que dibuja un Código QR 2D real 100% escaneable
 */
const QRCodeSVG = React.memo(({ value, size = 128, className = '' }) => {
  const matrix = useMemo(() => {
    try {
      return generateQRMatrix(value || 'CDI-PACK');
    } catch (e) {
      console.error('Error generando QR:', e);
      return [[1]];
    }
  }, [value]);

  const N = matrix.length;
  const quietZone = 3;
  const totalModules = N + quietZone * 2;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${totalModules} ${totalModules}`}
      shapeRendering="crispEdges"
      className={`bg-white rounded-lg p-1 ${className}`}
    >
      <rect width={totalModules} height={totalModules} fill="#ffffff" />
      {matrix.map((row, rIdx) =>
        row.map((cell, cIdx) =>
          cell ? (
            <rect
              key={`${rIdx}-${cIdx}`}
              x={cIdx + quietZone}
              y={rIdx + quietZone}
              width={1}
              height={1}
              fill="#000000"
            />
          ) : null
        )
      )}
    </svg>
  );
});

/**
 * Construye el payload oficial del Código QR de un bulto físico individual.
 * Genera un enlace directo (?cdi_doc=1&tipo=EMPAQUE&ped=...&pkg=...&bulto=...) para que cualquier
 * persona con su teléfono externo abra el visor limpio y descargue el PDF oficial CDI sin requerir login,
 * y para que el escáner interno de planta lo abra de inmediato dentro de la aplicación.
 */
export const buildPackageQRText = (packingList, pkg, pkgIndex, totalPackages) => {
  const pedNum = String(packingList?.pedidoNum || '').trim();
  const cliente = String(packingList?.cliente || 'CLIENTE GENERAL').trim();
  const tipo = String(pkg?.tipoEmpaque || 'PAQUETE').trim().toUpperCase();
  const numStr = String(pkg?.consecutivo || pkgIndex + 1).padStart(2, '0');
  const codigoPaquete = `${tipo} #${numStr}`;

  return buildPackingQRUrl({
    pedidoNum: pedNum,
    codigoPaquete,
    bultoNum: pkgIndex + 1,
    totalBultos: totalPackages,
    cliente,
    numeroEmpaque: packingList?.numeroEmpaque,
    codigoRemision: packingList?.codigoRemision,
    items: pkg?.items || []
  });
};

const makeValidUuid = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });

const PackingListsModal = () => {
  const {
    orders,
    setOrders,
    syncOrderToSupabase,
    syncOrdersBatchToSupabase,
    packingLists,
    setPackingLists,
    syncPackingListToSupabase,
    syncPackingListsBatchToSupabase,
    supervisorProfile,
    setShowPackingListsModal,
    scannedQrTarget,
    setScannedQrTarget
  } = useAppContext();

  const autoFinalizedGuardRef = useRef(new Set());

  // Vista principal del módulo: 'ACTIVAS' (Mesa de Empaque) vs 'HISTORIAL' (Listas Creadas y Terminadas)
  const [mainViewTab, setMainViewTab] = useState('ACTIVAS');
  // Etapa activa dentro del pedido seleccionado: 'ETAPA_1' | 'ETAPA_2' | 'ETAPA_3' | 'TODAS'
  const [activeStageTab, setActiveStageTab] = useState('ETAPA_1');

  // Pestaña activa de lista de empaque (solo listas activas por defecto)
  const [activeListId, setActiveListId] = useState(() => {
    const firstActive = (packingLists || []).find((l) => l.estadoLista !== 'TERMINADA');
    return firstActive ? firstActive.id : null;
  });

  // Estado temporal cuando el usuario consulta desde el Historial una lista que ya está cerrada/terminada sin meterla a las pestañas de la Mesa de Trabajo
  const [consultingClosedListId, setConsultingClosedListId] = useState(null);

  // Estado de Ventana Multitarea (Pantalla Completa por defecto y Minimizable)
  const [isMaximized, setIsMaximized] = useState(true);
  const [isMinimized, setIsMinimized] = useState(false);

  // Buscador de pedidos elegibles y filtros con debounce nativo y paginación visual
  const [searchPedidoInput, setSearchPedidoInput] = useState('');
  const debouncedSearchPedidoInput = useDebouncedValue(searchPedidoInput, 250);
  const [showNewListDropdown, setShowNewListDropdown] = useState(false);
  const [isTabsExpanded, setIsTabsExpanded] = useState(true);
  const [filterProductSearch, setFilterProductSearch] = useState('');
  const debouncedFilterProductSearch = useDebouncedValue(filterProductSearch, 250);

  // Estados para la sección de "Productos del Pedido Pendientes por Llegar a Empaque"
  const [isPendingArrivalExpanded, setIsPendingArrivalExpanded] = useState(true);
  const [selectedPendingAreaFilter, setSelectedPendingAreaFilter] = useState('TODAS');
  const [pendingArrivalSearch, setPendingArrivalSearch] = useState('');
  const debouncedPendingArrivalSearch = useDebouncedValue(pendingArrivalSearch, 250);
  const [erpOrderRows, setErpOrderRows] = useState([]);

  // Estados para la Vista de Historial de Listas de Empaque
  const [historySearchTerm, setHistorySearchTerm] = useState('');
  const debouncedHistorySearchTerm = useDebouncedValue(historySearchTerm, 250);
  const [historyStatusFilter, setHistoryStatusFilter] = useState('TODAS');

  // Límites visuales progresivos para equipos de gama baja
  const [visibleEmpaqueItemsLimit, setVisibleEmpaqueItemsLimit] = useState(25);
  const [visiblePendingArrivalLimit, setVisiblePendingArrivalLimit] = useState(25);
  const [visiblePackagesLimit, setVisiblePackagesLimit] = useState(20);
  const [visibleHistoryLimit, setVisibleHistoryLimit] = useState(24);

  // Estado del Modal Rojo Grande de Notificación cuando faltan productos por empacar/despachar al intentar cerrar
  const [incompleteCloseWarningModal, setIncompleteCloseWarningModal] = useState(null);

  // Estado de la Calculadora de Fraccionamiento y Agrupación por ítem
  // { openPanel: null | 'LOTES_IGUALES' | 'SUBPAQUETES' | 'AGRUPACION_MANUAL', tipoEmpaque: 'Paquete', numBultos: 1, undsPorBulto: 1, numSubpaquetes: 2, manualQty: 1, targetPkgId: 'NUEVO', observaciones: '' }
  const [itemCalculators, setItemCalculators] = useState({});

  // Modal de vista ampliada de Código QR
  const [qrPreviewPkg, setQrPreviewPkg] = useState(null);

  // Estado del Modal Configurador de Impresión (Etiquetas Térmicas 100×80 o Hoja Carta / A4 Láser)
  const [packingPrintConfig, setPackingPrintConfig] = useState({
    isOpen: false,
    mode: 'ROTULOS_QR', // 'ROTULOS_QR' | 'LISTA_COMPLETA'
    singlePkg: null,
    customListObj: null,
    presetId: '100x80',
    orientation: 'landscape',
    marginMm: 1.5,
    scalePct: 100,
    fitToPage: true,
    customWidthMm: 100,
    customHeightMm: 80
  });

  // Listas activas (no cerradas como terminadas) vs todas las listas en historial
  const activeWorkingLists = useMemo(() => {
    return (packingLists || []).filter((l) => l.estadoLista !== 'TERMINADA');
  }, [packingLists]);

  // Lista de empaque activa seleccionada en la mesa de trabajo (excluye terminadas salvo consulta puntual desde el Historial)
  const activePackingList = useMemo(() => {
    if (!packingLists || packingLists.length === 0) return null;
    if (consultingClosedListId) {
      const closedFound = packingLists.find((l) => l.id === consultingClosedListId);
      if (closedFound) return closedFound;
    }
    const foundActive = activeWorkingLists.find((l) => l.id === activeListId);
    if (foundActive) return foundActive;
    return activeWorkingLists[0] || null;
  }, [packingLists, activeListId, activeWorkingLists, consultingClosedListId]);

  useEffect(() => {
    if (!activePackingList?.id) return;
    if (activePackingList.estadoLista === 'TERMINADA') {
      setActiveStageTab('ETAPA_3');
    } else {
      setActiveStageTab('ETAPA_1');
    }
  }, [activePackingList?.id, activePackingList?.estadoLista]);

  // Si se abre PackingListsModal desde el Lector QR con un pedido y/o bulto escaneado, seleccionarlo automáticamente
  useEffect(() => {
    if (!scannedQrTarget || scannedQrTarget.type !== 'EMPAQUE') return;
    const ped = String(scannedQrTarget.pedidoNum || '').trim().toUpperCase();
    if (!ped || !Array.isArray(packingLists) || packingLists.length === 0) return;

    const matchedList = packingLists.find(
      (l) => l && String(l.pedidoNum || '').trim().toUpperCase() === ped
    );
    if (matchedList) {
      if (matchedList.estadoLista === 'TERMINADA') {
        setConsultingClosedListId(matchedList.id);
      } else {
        setConsultingClosedListId(null);
        setActiveListId(matchedList.id);
      }
      setMainViewTab('ACTIVAS');
      setIsMinimized(false);

      const pkgs = Array.isArray(matchedList.packages) ? matchedList.packages : [];
      if (pkgs.length > 0 && (scannedQrTarget.bultoNum || scannedQrTarget.codigoPaquete)) {
        const targetIdx = Math.max(
          0,
          pkgs.findIndex(
            (p, idx) =>
              idx + 1 === Number(scannedQrTarget.bultoNum) ||
              (scannedQrTarget.codigoPaquete &&
                String(p.codigoPaquete || '')
                  .toUpperCase()
                  .includes(String(scannedQrTarget.codigoPaquete).toUpperCase()))
          )
        );
        const targetPkg = pkgs[targetIdx] || pkgs[0];
        if (targetPkg) {
          setQrPreviewPkg({
            pkg: targetPkg,
            pkgIdx: targetIdx,
            totalPackages: pkgs.length,
            qrPayload: buildPackageQRText(matchedList, targetPkg, targetIdx, pkgs.length)
          });
        }
      }
      setScannedQrTarget(null);
    }
  }, [scannedQrTarget, packingLists, setScannedQrTarget]);

  // Cargar líneas de `ribisoft_pedidos` del pedido activo para detectar también ítems que aún estén en Administración/ERP
  // (Se eliminó el disparo de `cdi-force-sync` al cambiar `mainViewTab` para evitar descargas masivas innecesarias de Egress)
  useEffect(() => {
    let isMounted = true;
    const targetPed = String(activePackingList?.pedidoNum || '').trim();
    if (!targetPed) {
      setErpOrderRows([]);
      return;
    }

    const fetchErpItemsForOrder = async () => {
      try {
        const { data, error } = await supabase
          .from('ribisoft_pedidos')
          .select('*')
          .eq('pedido_sin', targetPed)
          .limit(200);
        if (!error && Array.isArray(data) && isMounted) {
          setErpOrderRows(data);
        }
      } catch (e) {
        console.error('Error consultando líneas ERP para pedido en Empaque:', e);
      }
    };

    fetchErpItemsForOrder();
    return () => {
      isMounted = false;
    };
  }, [activePackingList?.pedidoNum]);

  // Reset de límites progresivos al cambiar filtros o pedido activo
  useEffect(() => {
    setVisibleEmpaqueItemsLimit(25);
    setVisiblePackagesLimit(20);
  }, [activePackingList?.id, debouncedFilterProductSearch]);

  useEffect(() => {
    setVisiblePendingArrivalLimit(25);
  }, [activePackingList?.id, selectedPendingAreaFilter, debouncedPendingArrivalSearch]);

  useEffect(() => {
    setVisibleHistoryLimit(24);
  }, [debouncedHistorySearchTerm, historyStatusFilter, mainViewTab]);

  /**
   * 1. FILTRADO DE PEDIDOS CON PRODUCTOS EN 'EMPAQUE' (Y TOTAL DEL PEDIDO EN PLANTA):
   */
  const eligibleEmpaqueOrdersSummary = useMemo(() => {
    if (isMinimized) return [];
    const map = new Map();

    const totalByPedidoMap = new Map();
    (orders || []).forEach((o) => {
      if (!o || !o.pedidoNum) return;
      const ped = String(o.pedidoNum || '').trim().toUpperCase();
      if (!ped) return;
      totalByPedidoMap.set(ped, (totalByPedidoMap.get(ped) || 0) + 1);
    });

    (orders || []).forEach((o) => {
      if (!isOrderStrictlyInEmpaque(o)) return;
      const ped = String(o.pedidoNum || '').trim().toUpperCase();
      if (!ped) return;

      if (!map.has(ped)) {
        map.set(ped, {
          pedidoNum: ped,
          cliente: o.cliente || 'SIN CLIENTE',
          proyecto: o.nombre_proyecto || '',
          empaqueItemsCount: 0,
          empaqueTotalUnits: 0,
          totalOrderItemsInPlant: totalByPedidoMap.get(ped) || 0
        });
      }
      const entry = map.get(ped);
      entry.empaqueItemsCount += 1;
      entry.empaqueTotalUnits += Number(o.cantidad) || 1;
    });

    return Array.from(map.values()).sort(
      (a, b) => b.empaqueItemsCount - a.empaqueItemsCount
    );
  }, [orders, isMinimized]);

  // Sugerencias en el buscador superior
  const filteredOrderSuggestions = useMemo(() => {
    if (isMinimized) return [];
    if (!debouncedSearchPedidoInput.trim()) return eligibleEmpaqueOrdersSummary;
    return eligibleEmpaqueOrdersSummary.filter((item) =>
      matchesFlexibleSearch(debouncedSearchPedidoInput, [item.pedidoNum, item.cliente])
    );
  }, [eligibleEmpaqueOrdersSummary, debouncedSearchPedidoInput, isMinimized]);

  /**
   * PANORAMA COMPLETO DEL PEDIDO ACTIVO
   */
  const orderPanorama = useMemo(() => {
    if (isMinimized || !activePackingList?.pedidoNum) {
      return {
        totalOrderItemsCount: 0,
        totalOrderUnitsCount: 0,
        inEmpaqueItemsCount: 0,
        packedOrDispatchedItemsCount: 0,
        inEmpaqueOrDispatchedCount: 0,
        pendingArrivalItems: [],
        pendingByAreaList: []
      };
    }

    const targetPed = String(activePackingList.pedidoNum).trim().toUpperCase();
    const plantOrdersForPed = (orders || []).filter(
      (o) => o && String(o.pedidoNum || '').trim().toUpperCase() === targetPed
    );

    const inEmpaqueArr = [];
    const packedOrDispatchedArr = [];
    const pendingInOtherPlantAreasArr = [];

    plantOrdersForPed.forEach((o) => {
      const cod = String(o.codArticulo || o.codigo_item || 'S/C').trim().toUpperCase();
      const nom = String(o.nombre || o.descripcion || 'PRODUCTO SIN NOMBRE').trim().toUpperCase();
      const cant = Number(o.cantidad) || 1;

      if (isOrderStrictlyInEmpaque(o)) {
        inEmpaqueArr.push({
          id: o.id,
          codArticulo: cod,
          nombre: nom,
          cantidad: cant,
          areaActual: 'Empaque',
          estadoInterno: o.estadoInterno || 'En Empaque'
        });
      } else if (isOrderInDespachosOrDispatched(o)) {
        packedOrDispatchedArr.push({
          id: o.id,
          codArticulo: cod,
          nombre: nom,
          cantidad: cant,
          areaActual: o.areaActual || 'Despachos',
          estadoInterno: o.estadoInterno || 'En Despachos'
        });
      } else {
        const areaDisplay = String(o.areaActual || 'En Planta').trim();
        const transitoHacia = o.transferenciaPendiente?.haciaArea
          ? `En Tránsito hacia ${o.transferenciaPendiente.haciaArea}`
          : o.estadoInterno || 'En Proceso en Sección';

        pendingInOtherPlantAreasArr.push({
          id: o.id,
          codArticulo: cod,
          nombre: nom,
          cantidad: cant,
          areaActual: areaDisplay,
          estadoDetalle: transitoHacia,
          responsable: o.operarioAsignado || o.supervisor || ''
        });
      }
    });

    const seenErpKeys = new Set();
    (erpOrderRows || []).forEach((erpRow, idx) => {
      const codErp = String(erpRow.codigo_item ?? erpRow.articulo ?? '').trim().toUpperCase();
      const nomErp = String(erpRow.descripcion ?? erpRow.nombre ?? '').trim().toUpperCase();
      if (!codErp && !nomErp) return;

      const dedupKey = `${codErp}__${nomErp}`;
      if (seenErpKeys.has(dedupKey)) return;
      seenErpKeys.add(dedupKey);

      const alreadyInPlant = plantOrdersForPed.some((p) => {
        const pCod = String(p.codArticulo || p.codigo_item || '').trim().toUpperCase();
        const pNom = String(p.nombre || p.descripcion || '').trim().toUpperCase();
        if (codErp && pCod && codErp === pCod) return true;
        if (nomErp && pNom && nomErp === pNom) return true;
        return false;
      });

      if (!alreadyInPlant) {
        pendingInOtherPlantAreasArr.push({
          id: `ERP_${targetPed}_${idx}`,
          codArticulo: codErp || 'S/C',
          nombre: nomErp || 'PRODUCTO ERP',
          cantidad: Number(erpRow.cantidad) || 1,
          areaActual: 'Administración / Sin Iniciar en Planta',
          estadoDetalle: 'Pendiente por bajar a Producción',
          responsable: erpRow.programador || 'ERP'
        });
      }
    });

    const byAreaMap = new Map();
    pendingInOtherPlantAreasArr.forEach((item) => {
      const areaKey = item.areaActual || 'En Planta';
      if (!byAreaMap.has(areaKey)) {
        byAreaMap.set(areaKey, {
          area: areaKey,
          itemsCount: 0,
          unitsCount: 0
        });
      }
      const entry = byAreaMap.get(areaKey);
      entry.itemsCount += 1;
      entry.unitsCount += Number(item.cantidad) || 1;
    });

    const pendingByAreaList = Array.from(byAreaMap.values()).sort(
      (a, b) => b.itemsCount - a.itemsCount
    );

    const uniquePackedOrderIds = new Set(packedOrDispatchedArr.map((x) => x.id));
    (activePackingList?.packages || []).forEach((pkg) => {
      (pkg.items || []).forEach((it) => {
        if (it.orderId && !inEmpaqueArr.some((e) => e.id === it.orderId)) {
          uniquePackedOrderIds.add(it.orderId);
        }
      });
    });

    const packedOrDispatchedCount = Math.max(
      packedOrDispatchedArr.length,
      uniquePackedOrderIds.size
    );
    const inEmpaqueOrDispatchedCount = inEmpaqueArr.length + packedOrDispatchedCount;
    const totalOrderItemsCount =
      inEmpaqueOrDispatchedCount + pendingInOtherPlantAreasArr.length;

    const totalUnitsInPackages = (activePackingList?.packages || []).reduce(
      (acc, p) =>
        acc +
        (p.items || []).reduce(
          (s, it) =>
            s +
            (it.esSubpaqueteAdicional
              ? 0
              : Number(it.cantidadEnEsteBulto ?? it.cantidadEmpacada) || 0),
          0
        ),
      0
    );

    const totalUnitsPlantAndErp =
      inEmpaqueArr.reduce((s, i) => s + i.cantidad, 0) +
      Math.max(
        packedOrDispatchedArr.reduce((s, i) => s + i.cantidad, 0),
        totalUnitsInPackages
      ) +
      pendingInOtherPlantAreasArr.reduce((s, i) => s + i.cantidad, 0);

    return {
      totalOrderItemsCount,
      totalOrderUnitsCount: totalUnitsPlantAndErp,
      inEmpaqueItemsCount: inEmpaqueArr.length,
      packedOrDispatchedItemsCount: packedOrDispatchedCount,
      inEmpaqueOrDispatchedCount,
      pendingArrivalItems: pendingInOtherPlantAreasArr,
      pendingByAreaList
    };
  }, [activePackingList, orders, erpOrderRows, isMinimized]);

  const filteredPendingArrivalItems = useMemo(() => {
    if (isMinimized) return [];
    const q = debouncedPendingArrivalSearch.trim().toUpperCase();
    return (orderPanorama.pendingArrivalItems || []).filter((item) => {
      if (
        selectedPendingAreaFilter !== 'TODAS' &&
        item.areaActual !== selectedPendingAreaFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.codArticulo.toUpperCase().includes(q) ||
        item.nombre.toUpperCase().includes(q) ||
        item.areaActual.toUpperCase().includes(q)
      );
    });
  }, [orderPanorama.pendingArrivalItems, selectedPendingAreaFilter, debouncedPendingArrivalSearch, isMinimized]);

  /**
   * Catálogo estricto de productos en 'EMPAQUE' listos para asignar a bultos/QR
   */
  const orderProductsInEmpaque = useMemo(() => {
    if (isMinimized || !activePackingList?.pedidoNum) return [];
    const targetPed = String(activePackingList.pedidoNum).trim().toUpperCase();

    const strictEmpaqueOrders = (orders || []).filter(
      (o) =>
        String(o.pedidoNum || '').trim().toUpperCase() === targetPed &&
        isOrderStrictlyInEmpaque(o)
    );

    const catalogMap = new Map();

    strictEmpaqueOrders.forEach((o) => {
      const cod = String(o.codArticulo || o.codigo_item || 'S/C').trim().toUpperCase();
      const nom = String(o.nombre || 'PRODUCTO SIN NOMBRE').trim().toUpperCase();
      const key = `${o.id}__${cod}`;

      catalogMap.set(key, {
        itemKey: key,
        orderId: o.id,
        codArticulo: cod,
        nombre: nom,
        cantidadTotalPedido: Number(o.cantidad) || 1,
        areaActual: 'Empaque',
        estadoInterno: o.estadoInterno || 'En Espera',
        packingListCompletada: Boolean(o.packingListCompletada)
      });
    });

    const packedUnitsByKey = new Map();
    const bultosCountByKey = new Map();
    const packages = Array.isArray(activePackingList?.packages) ? activePackingList.packages : [];

    packages.forEach((pkg) => {
      (pkg.items || []).forEach((it) => {
        const k = it.itemKey;
        const qty = it.esSubpaqueteAdicional
          ? 0
          : Number(it.cantidadEnEsteBulto ?? it.cantidadEmpacada) || 0;
        if (k) {
          packedUnitsByKey.set(k, (packedUnitsByKey.get(k) || 0) + qty);
          bultosCountByKey.set(k, (bultosCountByKey.get(k) || 0) + 1);
        }
      });
    });

    return Array.from(catalogMap.values()).map((item) => {
      const cantidadEmpacada = packedUnitsByKey.get(item.itemKey) || 0;
      const cantidadPendiente = Math.max(0, item.cantidadTotalPedido - cantidadEmpacada);
      const bultosGenerados = bultosCountByKey.get(item.itemKey) || 0;
      const isFullyPacked =
        (cantidadPendiente === 0 && item.cantidadTotalPedido > 0) ||
        item.packingListCompletada;

      return {
        ...item,
        cantidadEmpacada,
        cantidadPendiente,
        bultosGenerados,
        isFullyPacked
      };
    });
  }, [activePackingList, orders, isMinimized]);

  // Inicializar valores por defecto de la calculadora para cada ítem pendiente en Empaque (Sin abrir paneles avanzados por defecto para no sobrecargar)
  useEffect(() => {
    setItemCalculators((prev) => {
      const next = { ...prev };
      let changed = false;

      orderProductsInEmpaque.forEach((item) => {
        if (item.cantidadPendiente <= 0) return;
        const curr = next[item.itemKey];
        if (!curr) {
          changed = true;
          next[item.itemKey] = {
            openPanel: null, // null (Vista limpia con botones directos) | 'LOTES_IGUALES' | 'SUBPAQUETES' | 'AGRUPACION_MANUAL'
            mode: 'LOTES_IGUALES',
            tipoEmpaque: 'Paquete',
            numBultos: 1,
            undsPorBulto: item.cantidadPendiente,
            numSubpaquetes: 2,
            unidadesParaSubpaquetes: 1,
            manualQty: item.cantidadPendiente,
            targetPkgId: 'NUEVO',
            observaciones: ''
          };
        } else {
          const totalAsignadoCalc =
            (Number(curr.numBultos) || 1) * (Number(curr.undsPorBulto) || 1);
          if (totalAsignadoCalc > item.cantidadPendiente && curr.numBultos === 1) {
            changed = true;
            next[item.itemKey] = {
              ...curr,
              undsPorBulto: item.cantidadPendiente,
              manualQty: Math.min(Number(curr.manualQty) || 1, item.cantidadPendiente)
            };
          }
        }
      });

      return changed ? next : prev;
    });
  }, [orderProductsInEmpaque]);

  const updateItemCalc = (itemKey, patch) => {
    setItemCalculators((prev) => ({
      ...prev,
      [itemKey]: {
        ...(prev[itemKey] || {
          openPanel: null,
          mode: 'LOTES_IGUALES',
          tipoEmpaque: 'Paquete',
          numBultos: 1,
          undsPorBulto: 1,
          numSubpaquetes: 2,
          unidadesParaSubpaquetes: 1,
          manualQty: 1,
          targetPkgId: 'NUEVO',
          observaciones: ''
        }),
        ...patch
      }
    }));
  };

  const pendingEmpaqueProducts = useMemo(() => {
    if (isMinimized) return [];
    return orderProductsInEmpaque.filter((item) => {
      if (item.isFullyPacked || item.cantidadPendiente <= 0) return false;
      if (!debouncedFilterProductSearch.trim()) return true;
      return matchesFlexibleSearch(debouncedFilterProductSearch, [
        item.codArticulo,
        item.nombre,
        item.estadoInterno
      ]);
    });
  }, [orderProductsInEmpaque, debouncedFilterProductSearch, isMinimized]);

  const completedEmpaqueProductsReadyForDispatch = useMemo(() => {
    if (isMinimized) return [];
    return orderProductsInEmpaque.filter((item) => item.isFullyPacked);
  }, [orderProductsInEmpaque, isMinimized]);

  const packingStats = useMemo(() => {
    if (isMinimized) {
      return {
        totalReferenciasEnEmpaque: 0,
        referenciasCompletas: 0,
        referenciasPendientesCount: 0,
        totalUnidadesEnEmpaque: 0,
        totalUnidadesEmpacadas: 0,
        totalUnidadesPendientes: 0,
        pctUnidades: 0
      };
    }
    const totalReferenciasEnEmpaque = orderProductsInEmpaque.length;
    const referenciasCompletas = completedEmpaqueProductsReadyForDispatch.length;
    const referenciasPendientesCount = pendingEmpaqueProducts.length;

    const totalUnitsInGeneratedPackages = (activePackingList?.packages || []).reduce(
      (acc, p) =>
        acc +
        (p.items || []).reduce(
          (s, it) =>
            s +
            (it.esSubpaqueteAdicional
              ? 0
              : Number(it.cantidadEnEsteBulto ?? it.cantidadEmpacada) || 0),
          0
        ),
      0
    );

    const totalUnidadesPendientesEnEmpaque = orderProductsInEmpaque.reduce(
      (acc, i) => acc + i.cantidadPendiente,
      0
    );

    const totalUnidadesEnEmpaqueYEmpacadas =
      totalUnitsInGeneratedPackages + totalUnidadesPendientesEnEmpaque;

    const pctUnidades =
      orderPanorama.totalOrderItemsCount > 0
        ? Math.min(
            100,
            Math.round(
              ((orderPanorama.packedOrDispatchedItemsCount + referenciasCompletas) /
                orderPanorama.totalOrderItemsCount) *
                100
            )
          )
        : totalUnidadesEnEmpaqueYEmpacadas > 0
        ? Math.min(
            100,
            Math.round(
              (totalUnitsInGeneratedPackages / totalUnidadesEnEmpaqueYEmpacadas) * 100
            )
          )
        : 0;

    return {
      totalReferenciasEnEmpaque,
      referenciasCompletas,
      referenciasPendientesCount,
      totalUnidadesEnEmpaque: totalUnidadesEnEmpaqueYEmpacadas,
      totalUnidadesEmpacadas: totalUnitsInGeneratedPackages,
      totalUnidadesPendientes: totalUnidadesPendientesEnEmpaque,
      pctUnidades
    };
  }, [
    orderProductsInEmpaque,
    completedEmpaqueProductsReadyForDispatch,
    pendingEmpaqueProducts,
    activePackingList,
    orderPanorama,
    isMinimized
  ]);

  const handleCreateOrOpenPackingList = (pedidoNumRaw, clienteRaw = '') => {
    const pedNum = String(pedidoNumRaw || '').trim().toUpperCase();
    if (!pedNum) return;

    const existing = (packingLists || []).find(
      (l) => String(l.pedidoNum || '').trim().toUpperCase() === pedNum
    );
    if (existing) {
      if (existing.estadoLista === 'TERMINADA') {
        const hasMoreInEmpaque = eligibleEmpaqueOrdersSummary.some(
          (s) => s.pedidoNum === pedNum
        );
        if (hasMoreInEmpaque) {
          const reopened = {
            ...existing,
            estadoLista: 'ACTIVA',
            actualizadoEn: new Date().toISOString()
          };
          setPackingLists((prev) =>
            prev.map((l) => (l.id === reopened.id ? reopened : l))
          );
          syncPackingListToSupabase(reopened);
          setConsultingClosedListId(null);
          setActiveListId(reopened.id);
          setMainViewTab('ACTIVAS');
        } else {
          setConsultingClosedListId(existing.id);
          setMainViewTab('ACTIVAS');
        }
      } else {
        setConsultingClosedListId(null);
        setActiveListId(existing.id);
        setMainViewTab('ACTIVAS');
      }
      setSearchPedidoInput('');
      setShowNewListDropdown(false);
      return;
    }

    const eligibleSummary = eligibleEmpaqueOrdersSummary.find(
      (s) => s.pedidoNum === pedNum
    );
    if (!eligibleSummary) {
      alert(
        `⚠️ Filtrado Estricto de Planta:\nEl pedido #${pedNum} aún no tiene productos en el área de 'EMPAQUE'.\n\nSolo se pueden iniciar listas de empaque cuando al menos 1 producto del pedido haya ingresado físicamente a 'EMPAQUE'.`
      );
      return;
    }

    const consecInfo = getNextPackingAndRemisionConsecutives(packingLists, orders, pedNum);

    const newList = {
      id: `PACKLIST_PED_${pedNum}`,
      tipoRegistro: 'PACKING_LIST',
      pedidoNum: pedNum,
      consecutivoEmpaqueNum: consecInfo.consecutivoNum,
      numeroEmpaque: consecInfo.numeroEmpaque,
      codigoRemision: consecInfo.codigoRemision,
      cliente: clienteRaw || eligibleSummary.cliente || 'CLIENTE GENERAL',
      proyecto: eligibleSummary.proyecto || '',
      estadoLista: 'ACTIVA',
      creadoEn: new Date().toISOString(),
      actualizadoEn: new Date().toISOString(),
      creadoPor: supervisorProfile?.name || supervisorProfile?.nombre || 'PLANTA / EMPAQUE',
      nextConsecutive: 1,
      packages: []
    };

    const updated = [newList, ...(packingLists || [])];
    setPackingLists(updated);
    syncPackingListToSupabase(newList);
    setConsultingClosedListId(null);
    setActiveListId(newList.id);
    setMainViewTab('ACTIVAS');
    setSearchPedidoInput('');
    setShowNewListDropdown(false);
  };

  /**
   * CIERRE / FINALIZACIÓN DE LISTA DE EMPAQUE CON NOTIFICACIÓN ROJA GRANDE PREVENTIVA
   */
  const handleAttemptClosePackingList = () => {
    if (!activePackingList) return;

    const faltanPorLlegarCount = orderPanorama.pendingArrivalItems.length;
    const faltanPorEmpacarCount = pendingEmpaqueProducts.length;
    const faltanPorPasarADespachosCount = completedEmpaqueProductsReadyForDispatch.length;
    const totalFaltantes =
      faltanPorLlegarCount + faltanPorEmpacarCount + faltanPorPasarADespachosCount;

    if (totalFaltantes > 0) {
      const updatedActiveList = {
        ...activePackingList,
        estadoLista: 'ACTIVA_PARCIAL',
        actualizadoEn: new Date().toISOString(),
        ultimoResumenPendientes: {
          totalPedido: orderPanorama.totalOrderItemsCount,
          faltanPorLlegar: faltanPorLlegarCount,
          faltanPorEmpacar: faltanPorEmpacarCount,
          faltanPorTransferirDespachos: faltanPorPasarADespachosCount
        }
      };

      setPackingLists((prev) =>
        prev.map((l) => (l.id === updatedActiveList.id ? updatedActiveList : l))
      );
      syncPackingListToSupabase(updatedActiveList);

      setIncompleteCloseWarningModal({
        pedidoNum: activePackingList.pedidoNum,
        cliente: activePackingList.cliente,
        totalPedidoItems: orderPanorama.totalOrderItemsCount,
        empacadosCount: orderPanorama.packedOrDispatchedItemsCount,
        bultosCount: (activePackingList.packages || []).length,
        faltanPorLlegarCount,
        faltanPorEmpacarCount,
        faltanPorPasarADespachosCount,
        totalFaltantes,
        areasSummary: orderPanorama.pendingByAreaList
      });
      return;
    }

    if ((activePackingList.packages || []).length === 0) {
      alert('No puedes finalizar una lista de empaque que aún no tiene bultos generados.');
      return;
    }

    const closeNowIso = new Date().toISOString();
    const closedBy = supervisorProfile?.name || supervisorProfile?.nombre || 'EMPAQUE';
    const finishedList = {
      ...activePackingList,
      estadoLista: 'TERMINADA',
      reabiertaManual: false,
      fechaCierre: closeNowIso,
      cerradoPor: closedBy,
      actualizadoEn: closeNowIso,
      packages: (activePackingList.packages || []).map((pkg) => ({
        ...pkg,
        entregadoADespachos: true,
        entregadoDespachosAt: pkg.entregadoDespachosAt || closeNowIso,
        entregadoDespachosPor: pkg.entregadoDespachosPor || pkg.empacadoPor || closedBy
      }))
    };

    const nextActive = activeWorkingLists.find((l) => l.id !== finishedList.id);

    setPackingLists((prev) =>
      prev.map((l) => (l.id === finishedList.id ? finishedList : l))
    );
    syncPackingListToSupabase(finishedList);
    setConsultingClosedListId(null);
    setActiveListId(nextActive ? nextActive.id : null);

    alert(
      `✅ Lista de Empaque del Pedido #${finishedList.pedidoNum} finalizada al 100%, retirada de la Mesa de Trabajo activa y almacenada en el Historial de Listas de Empaque.`
    );
    setMainViewTab('HISTORIAL');
  };

  const handleReopenPackingList = (listObj) => {
    if (!listObj) return;
    const reopened = {
      ...listObj,
      estadoLista: 'ACTIVA',
      reabiertaManual: true,
      actualizadoEn: new Date().toISOString()
    };
    setPackingLists((prev) => prev.map((l) => (l.id === reopened.id ? reopened : l)));
    syncPackingListToSupabase(reopened);
    setConsultingClosedListId(null);
    setActiveListId(reopened.id);
    setMainViewTab('ACTIVAS');
  };

  /**
   * Abrir o consultar una lista desde el Historial:
   * - Si la lista está activa: la selecciona en la Mesa de Trabajo.
   * - Si la lista está TERMINADA:
   *   * Si el pedido tiene productos pendientes por empacar en EMPAQUE, la reactiva como ACTIVA para seguir empacando.
   *   * Si ya no tiene productos por empacar (quedó cerrado), se abre solo en modo consulta sin aparecer como pestaña activa en la Mesa de Trabajo.
   */
  const handleOpenOrConsultFromHistory = (listObj) => {
    if (!listObj) return;
    if (listObj.estadoLista !== 'TERMINADA') {
      setConsultingClosedListId(null);
      setActiveListId(listObj.id);
      setMainViewTab('ACTIVAS');
      return;
    }

    const pedNum = String(listObj.pedidoNum || '').trim().toUpperCase();
    const hasPendingInEmpaque = (orders || []).some(
      (o) =>
        o &&
        String(o.pedidoNum || '').trim().toUpperCase() === pedNum &&
        isOrderStrictlyInEmpaque(o) &&
        !o.packingListCompletada
    );

    if (hasPendingInEmpaque) {
      handleReopenPackingList(listObj);
    } else {
      setConsultingClosedListId(listObj.id);
      setMainViewTab('ACTIVAS');
    }
  };

  const handleDeletePackingList = (listObj, e) => {
    if (e) e.stopPropagation();
    if (!listObj) return;
    if (
      !window.confirm(
        `¿Estás seguro de eliminar la Lista de Empaque del pedido #${listObj.pedidoNum}?`
      )
    ) {
      return;
    }
    const remaining = (packingLists || []).filter((l) => l.id !== listObj.id);
    const remainingActive = remaining.filter((l) => l.estadoLista !== 'TERMINADA');
    setPackingLists(remaining);
    syncPackingListToSupabase(listObj, true);
    if (consultingClosedListId === listObj.id) {
      setConsultingClosedListId(null);
    }
    if (activeListId === listObj.id) {
      setActiveListId(remainingActive[0]?.id || null);
    }
  };

  const reindexPackagesList = (packagesArr, pedidoNum) => {
    const total = packagesArr.length;
    return packagesArr.map((pkg, idx) => {
      const consec = idx + 1;
      const numPadded = String(consec).padStart(2, '0');
      const tipoUpper = String(pkg.tipoEmpaque || 'PAQUETE').trim().toUpperCase();
      return {
        ...pkg,
        consecutivo: consec,
        codigoPaquete: `${tipoUpper} #${numPadded}`,
        bultoPositionText: `Bulto ${consec} de ${total}`,
        codigoUnicoPedido: `${pedidoNum}-B${numPadded}`
      };
    });
  };

  /**
   * GENERACIÓN DE BULTOS RÁPIDA O AVANZADA:
   * Soporta:
   * 1) Acción Rápida Directa (`quickOverride`: ej. Todo en 1 paquete o 1 paquete por unidad)
   * 2) División de Cantidad en Lotes (`LOTES_IGUALES`: ej. 500 flautas -> 10 paquetes de 50 unds)
   * 3) Separación de un Producto Grande en Subpaquetes / Partes (`SUBPAQUETES`: ej. 1 mueble grande -> 3 subpaquetes con QR individual)
   * 4) Agrupación Manual en Caja / Guacal Mixto (`AGRUPACION_MANUAL`)
   */
  const handleGenerateBultosForItem = (prod, quickOverride = null) => {
    if (!activePackingList || !prod) return;
    const baseCalc = itemCalculators[prod.itemKey] || {
      openPanel: null,
      mode: 'LOTES_IGUALES',
      tipoEmpaque: 'Paquete',
      numBultos: 1,
      undsPorBulto: prod.cantidadPendiente,
      numSubpaquetes: 2,
      unidadesParaSubpaquetes: 1,
      manualQty: prod.cantidadPendiente,
      targetPkgId: 'NUEVO',
      observaciones: ''
    };

    const calc = quickOverride ? { ...baseCalc, ...quickOverride } : baseCalc;

    const currentPackages = Array.isArray(activePackingList.packages)
      ? [...activePackingList.packages]
      : [];

    const tipoUpper = String(calc.tipoEmpaque || 'Paquete').trim().toUpperCase();
    const obsClean = String(calc.observaciones || '').trim().toUpperCase();

    if (calc.mode === 'SUBPAQUETES') {
      // MODO ESPECIAL: DIVIDIR 1 PRODUCTO GRANDE EN MÚLTIPLES SUBPAQUETES / PARTES (Ej. 1 mueble en 3 subpaquetes)
      const numSubpaquetes = Math.floor(Number(calc.numSubpaquetes) || 0);
      const unidadesProducto = Math.max(
        1,
        Math.min(
          prod.cantidadPendiente,
          Math.floor(Number(calc.unidadesParaSubpaquetes) || 1)
        )
      );

      if (numSubpaquetes < 2) {
        alert('⚠️ Para separar un producto grande en subpaquetes, indica al menos 2 subpaquetes.');
        return;
      }

      if (unidadesProducto > prod.cantidadPendiente) {
        alert(
          `❌ Solo tienes ${prod.cantidadPendiente} unidad(es) pendiente(s) de este producto.`
        );
        return;
      }

      const subGroupId = makeValidUuid();

      for (let i = 0; i < numSubpaquetes; i++) {
        const nextNum = currentPackages.length + 1;
        const numPadded = String(nextNum).padStart(2, '0');
        const subLabel = `SUBPAQUETE ${i + 1} DE ${numSubpaquetes}`;

        currentPackages.push({
          id: makeValidUuid(),
          consecutivo: nextNum,
          codigoPaquete: `${tipoUpper} #${numPadded}`,
          tipoEmpaque: tipoUpper,
          observaciones: obsClean ? `${subLabel} - ${obsClean}` : subLabel,
          fechaEmpaque: new Date().toISOString(),
          empacadoPor: supervisorProfile?.name || supervisorProfile?.nombre || 'EMPAQUE',
          subpaqueteGroupId: subGroupId,
          loteFraccionadoInfo: subLabel,
          items: [
            {
              itemKey: prod.itemKey,
              orderId: prod.orderId,
              codArticulo: prod.codArticulo,
              nombre: prod.nombre,
              // Solo el primer subpaquete descuenta las unidades del saldo matemático para no duplicar el conteo de inventario
              cantidadEnEsteBulto: i === 0 ? unidadesProducto : 0,
              cantidadEmpacada: i === 0 ? unidadesProducto : 0,
              cantidadMostradaBulto: unidadesProducto,
              esSubpaqueteAdicional: i > 0,
              subpaqueteGroupId: subGroupId,
              subpaqueteLabel: subLabel,
              cantidadTotalItem: prod.cantidadTotalPedido,
              cantidadTotalPedido: prod.cantidadTotalPedido,
              textoContenidoBulto: `${unidadesProducto} de ${prod.cantidadTotalPedido} unds (${subLabel})`,
              areaOrigen: 'Empaque'
            }
          ]
        });
      }
    } else if (calc.mode === 'LOTES_IGUALES') {
      const numBultos = Math.floor(Number(calc.numBultos) || 0);
      const undsPorBulto = Math.floor(Number(calc.undsPorBulto) || 0);
      const totalUnidadesAGenerar = numBultos * undsPorBulto;

      if (numBultos <= 0 || undsPorBulto <= 0) {
        alert('⚠️ La cantidad de paquetes y las unidades por paquete deben ser mayores a 0.');
        return;
      }

      if (totalUnidadesAGenerar > prod.cantidadPendiente) {
        alert(
          `❌ Error de Saldo Matemático:\nIntentas distribuir ${numBultos} paquetes × ${undsPorBulto} unds = ${totalUnidadesAGenerar} unidades, pero el producto [${prod.codArticulo}] solo tiene ${prod.cantidadPendiente} unidades disponibles por empacar (Total del pedido: ${prod.cantidadTotalPedido} unds).`
        );
        return;
      }

      for (let i = 0; i < numBultos; i++) {
        const nextNum = currentPackages.length + 1;
        const numPadded = String(nextNum).padStart(2, '0');
        currentPackages.push({
          id: makeValidUuid(),
          consecutivo: nextNum,
          codigoPaquete: `${tipoUpper} #${numPadded}`,
          tipoEmpaque: tipoUpper,
          observaciones: obsClean,
          fechaEmpaque: new Date().toISOString(),
          empacadoPor: supervisorProfile?.name || supervisorProfile?.nombre || 'EMPAQUE',
          loteFraccionadoInfo: `${i + 1} de ${numBultos}`,
          items: [
            {
              itemKey: prod.itemKey,
              orderId: prod.orderId,
              codArticulo: prod.codArticulo,
              nombre: prod.nombre,
              cantidadEnEsteBulto: undsPorBulto,
              cantidadEmpacada: undsPorBulto,
              cantidadMostradaBulto: undsPorBulto,
              cantidadTotalItem: prod.cantidadTotalPedido,
              cantidadTotalPedido: prod.cantidadTotalPedido,
              textoContenidoBulto: `${undsPorBulto} de ${prod.cantidadTotalPedido} unds`,
              areaOrigen: 'Empaque'
            }
          ]
        });
      }
    } else {
      // MODO B: AGRUPACIÓN MANUAL / CAJA MIXTA
      const manualQty = Math.floor(Number(calc.manualQty) || 0);
      if (manualQty <= 0) {
        alert('⚠️ Ingresa una cantidad de unidades válida mayor a 0.');
        return;
      }
      if (manualQty > prod.cantidadPendiente) {
        alert(
          `❌ Error de Saldo Matemático:\nIntentas agregar ${manualQty} unidades, pero solo quedan ${prod.cantidadPendiente} unidades pendientes de las ${prod.cantidadTotalPedido} totales del producto.`
        );
        return;
      }

      const newItemPayload = {
        itemKey: prod.itemKey,
        orderId: prod.orderId,
        codArticulo: prod.codArticulo,
        nombre: prod.nombre,
        cantidadEnEsteBulto: manualQty,
        cantidadEmpacada: manualQty,
        cantidadMostradaBulto: manualQty,
        cantidadTotalItem: prod.cantidadTotalPedido,
        cantidadTotalPedido: prod.cantidadTotalPedido,
        textoContenidoBulto: `${manualQty} de ${prod.cantidadTotalPedido} unds`,
        areaOrigen: 'Empaque'
      };

      if (calc.targetPkgId && calc.targetPkgId !== 'NUEVO') {
        const pkgIdx = currentPackages.findIndex((p) => p.id === calc.targetPkgId);
        if (pkgIdx === -1) {
          alert('Selecciona un bulto/caja existente válido o elige "Crear Nuevo Bulto Mixto".');
          return;
        }
        const targetPkg = { ...currentPackages[pkgIdx] };
        const existingItems = Array.isArray(targetPkg.items) ? [...targetPkg.items] : [];
        const sameItemIdx = existingItems.findIndex((i) => i.itemKey === prod.itemKey);

        if (sameItemIdx >= 0) {
          const updatedQtyInBulto =
            (Number(
              existingItems[sameItemIdx].cantidadEnEsteBulto ??
                existingItems[sameItemIdx].cantidadEmpacada
            ) || 0) + manualQty;
          existingItems[sameItemIdx] = {
            ...existingItems[sameItemIdx],
            cantidadEnEsteBulto: updatedQtyInBulto,
            cantidadEmpacada: updatedQtyInBulto,
            cantidadMostradaBulto: updatedQtyInBulto,
            textoContenidoBulto: `${updatedQtyInBulto} de ${prod.cantidadTotalPedido} unds`
          };
        } else {
          existingItems.push(newItemPayload);
        }

        targetPkg.items = existingItems;
        if (obsClean) targetPkg.observaciones = obsClean;
        currentPackages[pkgIdx] = targetPkg;
      } else {
        const nextNum = currentPackages.length + 1;
        const numPadded = String(nextNum).padStart(2, '0');
        currentPackages.push({
          id: makeValidUuid(),
          consecutivo: nextNum,
          codigoPaquete: `${tipoUpper} #${numPadded}`,
          tipoEmpaque: tipoUpper,
          observaciones: obsClean,
          fechaEmpaque: new Date().toISOString(),
          empacadoPor: supervisorProfile?.name || supervisorProfile?.nombre || 'EMPAQUE',
          items: [newItemPayload]
        });
      }
    }

    const reindexed = reindexPackagesList(currentPackages, activePackingList.pedidoNum);
    const updatedList = {
      ...activePackingList,
      actualizadoEn: new Date().toISOString(),
      nextConsecutive: reindexed.length + 1,
      packages: reindexed
    };

    setPackingLists((prev) => prev.map((l) => (l.id === updatedList.id ? updatedList : l)));
    syncPackingListToSupabase(updatedList);

    const usedUnits =
      calc.mode === 'SUBPAQUETES'
        ? Math.max(1, Math.floor(Number(calc.unidadesParaSubpaquetes) || 1))
        : calc.mode === 'LOTES_IGUALES'
        ? (Number(calc.numBultos) || 1) * (Number(calc.undsPorBulto) || 1)
        : Number(calc.manualQty) || 1;
    const remainingAfter = Math.max(0, prod.cantidadPendiente - usedUnits);

    updateItemCalc(prod.itemKey, {
      openPanel: remainingAfter > 0 ? calc.openPanel : null,
      numBultos: 1,
      undsPorBulto: Math.max(1, remainingAfter),
      manualQty: Math.max(1, remainingAfter),
      observaciones: ''
    });
  };

  const handleTransferToDespachos = async (itemsToTransfer) => {
    const validItems = (Array.isArray(itemsToTransfer) ? itemsToTransfer : [itemsToTransfer]).filter(
      (it) => it && it.orderId && it.isFullyPacked
    );

    if (validItems.length === 0) {
      alert('Solo se pueden transferir a Despachos los productos que tengan el 100% de sus unidades asignadas a bultos con QR.');
      return;
    }

    const totalPackagesOrder = (activePackingList?.packages || []).length;
    const confirmMsg =
      validItems.length === 1
        ? `¿Confirmas transferir el producto [${validItems[0].codArticulo}] ${validItems[0].nombre} (${validItems[0].cantidadTotalPedido} unds empacadas) al área de DESPACHOS (Estado: EN ESPERA)?`
        : `¿Confirmas transferir ${validItems.length} productos 100% empacados del Pedido #${activePackingList?.pedidoNum} al área de DESPACHOS (Estado: EN ESPERA)?`;

    if (!window.confirm(confirmMsg)) return;

    const targetOrderIds = new Set(validItems.map((i) => i.orderId));
    const nowIso = new Date().toISOString();
    const consecInfo = getNextPackingAndRemisionConsecutives(
      packingLists,
      orders,
      activePackingList?.pedidoNum
    );
    const resolvedNumeroEmpaque =
      activePackingList?.numeroEmpaque || consecInfo.numeroEmpaque;
    const resolvedCodigoRemision =
      activePackingList?.codigoRemision || consecInfo.codigoRemision;

    let updatedListSnapshot = null;
    const deliveredBy = supervisorProfile?.name || supervisorProfile?.nombre || 'EMPAQUE';
    if (activePackingList) {
      const updatedPackages = (activePackingList.packages || []).map((pkg) => {
        const nextItems = (pkg.items || []).map((it) =>
          targetOrderIds.has(it.orderId)
            ? { ...it, transferidoADespachos: true, fechaTransferencia: nowIso }
            : it
        );
        const touchesDeliveredItem = nextItems.some((it) => it.transferidoADespachos);
        return touchesDeliveredItem
          ? {
              ...pkg,
              entregadoADespachos: true,
              entregadoDespachosAt: pkg.entregadoDespachosAt || nowIso,
              entregadoDespachosPor: pkg.entregadoDespachosPor || pkg.empacadoPor || deliveredBy,
              items: nextItems
            }
          : { ...pkg, items: nextItems };
      });

      const remainingReadyNotTransferred = completedEmpaqueProductsReadyForDispatch.filter(
        (it) => !targetOrderIds.has(it.orderId)
      ).length;
      const isCompleteNow =
        remainingReadyNotTransferred === 0 &&
        pendingEmpaqueProducts.length === 0 &&
        orderPanorama.pendingArrivalItems.length === 0 &&
        updatedPackages.length > 0;

      updatedListSnapshot = {
        ...activePackingList,
        id: `PACKLIST_PED_${String(activePackingList.pedidoNum || '').trim().toUpperCase()}`,
        consecutivoEmpaqueNum:
          activePackingList.consecutivoEmpaqueNum || consecInfo.consecutivoNum,
        numeroEmpaque: resolvedNumeroEmpaque,
        codigoRemision: resolvedCodigoRemision,
        estadoLista: isCompleteNow ? 'TERMINADA' : activePackingList.estadoLista,
        reabiertaManual: isCompleteNow ? false : activePackingList.reabiertaManual,
        fechaCierre: isCompleteNow ? nowIso : activePackingList.fechaCierre,
        cerradoPor: isCompleteNow
          ? deliveredBy
          : activePackingList.cerradoPor,
        actualizadoEn: nowIso,
        packages: updatedPackages
      };
    }

    const ordersToSync = [];

    const updatedOrders = (orders || []).map((ord) => {
      if (!targetOrderIds.has(ord.id)) return ord;

      const bultosDeEsteItem = (activePackingList?.packages || [])
        .filter((pkg) => (pkg.items || []).some((it) => it.orderId === ord.id))
        .map((pkg) => pkg.codigoPaquete);

      const historyEntry = {
        fecha: nowIso,
        supervisor: deliveredBy,
        accion: `Lista de Empaque Completada (${resolvedNumeroEmpaque} / ${resolvedCodigoRemision} • ${bultosDeEsteItem.join(', ') || `${totalPackagesOrder} bultos`}) -> Transferido a Despachos (EN ESPERA)`,
        entrega: 'EMPAQUE',
        recibe: 'DESPACHOS',
        nota: `Empaque 100% verificado (${ord.cantidad} unds) • ${resolvedNumeroEmpaque} • ${resolvedCodigoRemision}`
      };

      const updatedOrd = {
        ...ord,
        areaActual: 'Despachos',
        estadoInterno: 'EN ESPERA',
        transferenciaPendiente: null,
        packingListCompletada: true,
        guia_despacho: resolvedCodigoRemision,
        resumenEmpaque: {
          pedidoNum: activePackingList?.pedidoNum,
          numeroEmpaque: resolvedNumeroEmpaque,
          codigoRemision: resolvedCodigoRemision,
          totalBultosPedido: totalPackagesOrder,
          bultosProducto: bultosDeEsteItem,
          fechaTransferenciaDespachos: nowIso
        },
        packingListSnapshot: updatedListSnapshot || null,
        historial: [...(ord.historial || []), historyEntry]
      };

      ordersToSync.push(updatedOrd);
      return updatedOrd;
    });

    setOrders(updatedOrders);
    if (syncOrdersBatchToSupabase) {
      await syncOrdersBatchToSupabase(ordersToSync);
    } else {
      for (const oSync of ordersToSync) {
        await syncOrderToSupabase(oSync);
      }
    }

    if (updatedListSnapshot) {
      setPackingLists((prev) =>
        prev.map((l) =>
          String(l.pedidoNum || '').trim().toUpperCase() ===
          String(updatedListSnapshot.pedidoNum || '').trim().toUpperCase()
            ? updatedListSnapshot
            : l
        )
      );
      await syncPackingListToSupabase(updatedListSnapshot);
    }
  };

  const handleRemoveItemFromPackage = (pkgId, itemIdx) => {
    if (!activePackingList) return;
    const currentPackages = Array.isArray(activePackingList.packages)
      ? [...activePackingList.packages]
      : [];
    const pkgIndex = currentPackages.findIndex((p) => p.id === pkgId);
    if (pkgIndex === -1) return;

    const targetPkg = { ...currentPackages[pkgIndex] };
    const newItems = (targetPkg.items || []).filter((_, idx) => idx !== itemIdx);

    let updatedPackages;
    if (newItems.length === 0) {
      updatedPackages = currentPackages.filter((p) => p.id !== pkgId);
    } else {
      targetPkg.items = newItems;
      currentPackages[pkgIndex] = targetPkg;
      updatedPackages = currentPackages;
    }

    const reindexed = reindexPackagesList(updatedPackages, activePackingList.pedidoNum);
    const updatedList = {
      ...activePackingList,
      actualizadoEn: new Date().toISOString(),
      nextConsecutive: reindexed.length + 1,
      packages: reindexed
    };

    setPackingLists((prev) => prev.map((l) => (l.id === updatedList.id ? updatedList : l)));
    syncPackingListToSupabase(updatedList);
  };

  const handleDeletePackage = (pkgId) => {
    if (!activePackingList) return;
    const targetPkg = (activePackingList.packages || []).find((p) => p.id === pkgId);
    const isSubpkgGroup = Boolean(targetPkg?.subpaqueteGroupId);

    if (
      !window.confirm(
        isSubpkgGroup
          ? 'Este bulto forma parte de un producto dividido en subpaquetes. ¿Deseas eliminar todos los subpaquetes de este producto para que regrese al saldo pendiente?'
          : '¿Deseas eliminar este bulto de la lista? Las unidades regresarán al saldo pendiente por empacar.'
      )
    ) {
      return;
    }

    const filtered = (activePackingList.packages || []).filter((p) =>
      isSubpkgGroup
        ? p.subpaqueteGroupId !== targetPkg.subpaqueteGroupId
        : p.id !== pkgId
    );
    const reindexed = reindexPackagesList(filtered, activePackingList.pedidoNum);

    const updatedList = {
      ...activePackingList,
      actualizadoEn: new Date().toISOString(),
      nextConsecutive: reindexed.length + 1,
      packages: reindexed
    };

    setPackingLists((prev) => prev.map((l) => (l.id === updatedList.id ? updatedList : l)));
    syncPackingListToSupabase(updatedList);
  };

  const handlePrint = (mode = 'LISTA_COMPLETA', singlePkg = null, customListObj = null) => {
    const targetList = customListObj || activePackingList;
    if (!targetList) return;
    const allPackages = targetList.packages || [];
    const packagesToPrint = singlePkg ? [singlePkg] : allPackages;

    if (packagesToPrint.length === 0) {
      alert('Aún no hay bultos/paquetes generados en esta lista de empaque para imprimir.');
      return;
    }

    const isLabels = mode === 'ROTULOS_QR';
    setPackingPrintConfig((prev) => ({
      ...prev,
      isOpen: true,
      mode,
      singlePkg,
      customListObj: targetList,
      presetId: isLabels ? '100x80' : 'letter',
      orientation: isLabels ? 'landscape' : 'portrait',
      marginMm: isLabels ? 1.5 : 8,
      scalePct: 100,
      fitToPage: true
    }));
  };

  const executePackingPrint = () => {
    const targetList = packingPrintConfig.customListObj || activePackingList;
    if (!targetList) return;
    const allPackages = targetList.packages || [];
    const packagesToPrint = packingPrintConfig.singlePkg
      ? [packingPrintConfig.singlePkg]
      : allPackages;

    if (packagesToPrint.length === 0) {
      alert('Aún no hay bultos/paquetes generados en esta lista de empaque para imprimir.');
      return;
    }

    const mode = packingPrintConfig.mode || 'ROTULOS_QR';
    const cfg = resolvePrintDimensions({
      presetId: packingPrintConfig.presetId,
      orientation: packingPrintConfig.orientation,
      marginMm: packingPrintConfig.marginMm,
      scalePct: packingPrintConfig.scalePct,
      fitToPage: packingPrintConfig.fitToPage,
      customWidthMm: packingPrintConfig.customWidthMm,
      customHeightMm: packingPrintConfig.customHeightMm
    });

    const isThermalLabel = cfg.pageWidthMm <= 125 && cfg.pageHeightMm <= 125;
    const totalPackagesCount = allPackages.length;
    const consecPrintInfo = getNextPackingAndRemisionConsecutives(
      packingLists,
      orders,
      targetList.pedidoNum
    );
    const numeroEmpaqueDoc =
      targetList.numeroEmpaque || consecPrintInfo.numeroEmpaque || 'EMP-0001';
    const codigoRemisionDoc =
      targetList.codigoRemision || consecPrintInfo.codigoRemision || 'REM-0001';

    const renderQRInlineSVG = (text, pxSize = 110) => {
      const mat = generateQRMatrix(text || 'CDI', { ecl: 'M' });
      const N = mat.length;
      const qz = 2;
      const tot = N + qz * 2;
      let rects = '';
      for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
          if (mat[r][c]) {
            rects += `<rect x="${c + qz}" y="${r + qz}" width="1" height="1" fill="#000"/>`;
          }
        }
      }
      return `<svg width="${pxSize}" height="${pxSize}" style="width:${pxSize}px;height:${pxSize}px;display:block;margin:0 auto;" viewBox="0 0 ${tot} ${tot}" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg"><rect width="${tot}" height="${tot}" fill="#fff"/>${rects}</svg>`;
    };

    const printWindow = window.open('', '_blank', 'width=1020,height=780');
    if (!printWindow) {
      alert('Por favor habilita las ventanas emergentes para imprimir.');
      return;
    }

    if (mode === 'ROTULOS_QR') {
      const labelsHtml = packagesToPrint
        .map((pkg) => {
          const realIdx = allPackages.findIndex((p) => p.id === pkg.id);
          const idxToUse = realIdx >= 0 ? realIdx : 0;
          const qrText = buildPackageQRText(targetList, pkg, idxToUse, totalPackagesCount);
          const qrSvg = renderQRInlineSVG(qrText, isThermalLabel ? 84 : 118);
          const tipo = String(pkg.tipoEmpaque || 'PAQUETE').toUpperCase();
          const numPadded = String(pkg.consecutivo || idxToUse + 1).padStart(2, '0');

          const itemsRows = (pkg.items || [])
            .map((it) => {
              const cantBulto =
                Number(it.cantidadMostradaBulto ?? it.cantidadEnEsteBulto ?? it.cantidadEmpacada) ||
                1;
              const cantTotalItem =
                Number(it.cantidadTotalItem ?? it.cantidadTotalPedido) || cantBulto;
              return `
                <div style="border: 1.2px solid #94a3b8; border-radius: 4px; padding: 3px 6px; margin-bottom: 3px; display: flex; justify-content: space-between; align-items: center; gap: 6px; background: #f8fafc;">
                  <div style="font-size: 8.5pt; font-weight: 900; color: #0f172a; line-height: 1.15;">
                    <span style="background: #0f172a; color: #fff; padding: 1px 5px; border-radius: 3px; font-family: monospace; margin-right: 4px; font-size: 7.5pt;">${it.codArticulo || 'S/C'}</span>
                    ${it.nombre || ''}
                  </div>
                  <div style="font-size: 8pt; font-weight: 900; background: #fef3c7; border: 1px solid #f59e0b; color: #92400e; padding: 2px 6px; border-radius: 4px; white-space: nowrap;">
                    ${
                      it.subpaqueteLabel
                        ? `${cantBulto}/${cantTotalItem} (${it.subpaqueteLabel})`
                        : `${cantBulto} de ${cantTotalItem} unds`
                    }
                  </div>
                </div>
              `;
            })
            .join('');

          return `
            <div class="qr-label-card">
              <table style="width:100%;height:100%;border-collapse:collapse;">
                <tr>
                  <td colspan="2" style="background:#0f172a;color:#ffffff;padding:4px 8px;border-bottom:2px solid #0f172a;">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                      <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                        <div style="background:#ffffff;padding:2px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex-shrink:0;">
                          ${buildCdiLogoHtml(32)}
                        </div>
                        <div style="min-width:0;">
                          <div style="font-size:6.5pt;font-weight:900;letter-spacing:0.03em;color:#38bdf8;text-transform:uppercase;">
                            REMISIÓN DEL PAQUETE • ${numeroEmpaqueDoc} • ${codigoRemisionDoc}
                          </div>
                          <div style="font-size:12pt;font-weight:900;color:#ffffff;line-height:1.05;">
                            PEDIDO #${targetList.pedidoNum}
                          </div>
                          <div style="font-size:7.8pt;font-weight:800;color:#cbd5e1;text-transform:uppercase;">
                            CLIENTE: ${targetList.cliente}
                          </div>
                        </div>
                      </div>
                      <div style="text-align:right;background:#fbbf24;color:#0f172a;padding:3px 8px;border-radius:5px;white-space:nowrap;">
                        <div style="font-size:10pt;font-weight:900;line-height:1.05;">${tipo} #${numPadded}</div>
                        <div style="font-size:6.8pt;font-weight:900;">BULTO ${idxToUse + 1} DE ${totalPackagesCount}</div>
                        <div style="font-size:6pt;font-weight:900;color:#1e293b;">${numeroEmpaqueDoc}</div>
                      </div>
                    </div>
                  </td>
                </tr>
                <tr>
                  <td style="width:106px;padding:4px;border-right:1.5px solid #0f172a;text-align:center;vertical-align:middle;background:#f8fafc;">
                    <div style="display:inline-block;border:1.5px solid #0f172a;border-radius:6px;padding:3px;background:#fff;">
                      ${qrSvg}
                    </div>
                    <div style="font-size:6.2pt;font-weight:900;font-family:monospace;margin-top:2px;color:#0f172a;line-height:1.1;">
                      ${codigoRemisionDoc}<br/>#${targetList.pedidoNum}-B${numPadded}
                    </div>
                  </td>
                  <td style="padding:4px 7px;vertical-align:middle;">
                    <div style="font-size:6.8pt;font-weight:900;text-transform:uppercase;color:#334155;margin-bottom:2px;">
                      CONTENIDO EXACTO DE ESTE PAQUETE (${numeroEmpaqueDoc}):
                    </div>
                    ${itemsRows}
                  </td>
                </tr>
                <tr>
                  <td colspan="2" style="padding:3px 7px;border-top:1.5px solid #0f172a;background:#fef3c7;">
                    <div style="display:flex;justify-content:space-between;align-items:center;font-size:6.8pt;font-weight:900;color:#0f172a;text-transform:uppercase;">
                      <span>${pkg.observaciones ? `OBS: ${pkg.observaciones}` : `${numeroEmpaqueDoc} • ${codigoRemisionDoc} • TRAZABILIDAD CDI`}</span>
                      <span>FECHA: ${new Date().toLocaleDateString('es-CO')}</span>
                    </div>
                  </td>
                </tr>
              </table>
            </div>
          `;
        })
        .join('');

      printWindow.document.write(`
        <!DOCTYPE html>
        <html lang="es">
          <head>
            <meta charset="utf-8" />
            <title>Remisión de Paquete (${numeroEmpaqueDoc}) - Pedido #${targetList.pedidoNum}</title>
            <style id="dynamic-page-style">
              @page {
                margin: 0mm !important;
              }
            </style>
            <style id="dynamic-screen-style">
              @media screen {
                .qr-label-card {
                  width: ${cfg.pageWidthMm}mm;
                  min-height: ${Math.max(44, cfg.pageHeightMm - 4)}mm;
                }
              }
            </style>
            <style>
              * {
                box-sizing: border-box;
                -webkit-print-color-adjust: exact !important;
                print-color-adjust: exact !important;
              }
              html, body {
                font-family: Arial, sans-serif;
                margin: 0;
                padding: 0;
                background: #0f172a;
                color: #0f172a;
              }
              .no-print-bar {
                background: #0f172a;
                color: #f8fafc;
                padding: 10px 16px;
                display: flex;
                flex-wrap: wrap;
                justify-content: space-between;
                align-items: center;
                gap: 10px;
                border-bottom: 2px solid #334155;
                position: sticky;
                top: 0;
                z-index: 100;
              }
              .no-print-bar button, .no-print-bar select {
                border: none;
                padding: 7px 11px;
                border-radius: 8px;
                font-weight: 800;
                cursor: pointer;
                font-size: 11px;
                text-transform: uppercase;
              }
              .preview-stage {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 14px;
                padding: 20px;
                zoom: ${(cfg.scalePct / 100).toFixed(2)};
              }
              .qr-label-card {
                background: #ffffff;
                border: 2px solid #0f172a;
                border-radius: 6px;
                overflow: hidden;
                page-break-after: always;
                break-after: page;
                box-shadow: 0 12px 30px rgba(0,0,0,0.45);
              }
              .qr-label-card:last-child {
                page-break-after: auto;
                break-after: auto;
              }
              @media print {
                html, body {
                  background: #ffffff !important;
                  width: 100% !important;
                  margin: 0 !important;
                  padding: 0 !important;
                }
                .no-print-bar { display: none !important; }
                .preview-stage {
                  padding: 0 !important;
                  margin: 0 !important;
                  gap: 0 !important;
                  width: 100% !important;
                  display: block !important;
                }
                .qr-label-card {
                  width: 100% !important;
                  max-width: 100% !important;
                  height: 96vh !important;
                  max-height: 96vh !important;
                  box-shadow: none !important;
                  margin: 0 !important;
                  padding: 0 !important;
                  overflow: hidden !important;
                  page-break-inside: avoid !important;
                  break-inside: avoid !important;
                }
              }
            </style>
          </head>
          <body>
            <div class="no-print-bar">
              <div>
                <div style="font-size:13px;font-weight:900;color:#fbbf24;">
                  📦 HOJA DE REMISIÓN DEL PAQUETE (${numeroEmpaqueDoc} • ${codigoRemisionDoc}) — <span id="dim-indicator">${cfg.pageWidthMm} × ${cfg.pageHeightMm} mm</span>
                </div>
                <div style="font-size:11px;color:#cbd5e1;">
                  Con Logo Oficial CDI y consecutivos automáticos • Se expande al 100% de la etiqueta o página.
                </div>
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                <select onchange="changePaperSize(this.value)" style="background:#1e293b;color:#38bdf8;border:1px solid #475569;">
                  <option value="auto_100x80" selected>🏷️ Rollo Térmico Nativo 100×80 (100%)</option>
                  <option value="100x80">🏷️ Medida Fija 100×80 mm</option>
                  <option value="100x50">🏷️ Térmica 100×50 mm</option>
                  <option value="80x50">🏷️ Térmica 80×50 mm</option>
                  <option value="half_letter">📄 Media Carta (216×140)</option>
                  <option value="letter">📄 Hoja Carta (Láser)</option>
                  <option value="a4">📄 Hoja A4 (Láser)</option>
                </select>
                <button onclick="adjustZoom(-0.06)" style="background:#1e293b;color:#e2e8f0;border:1px solid #475569;">➖ Escala</button>
                <button onclick="resetZoom()" style="background:#0284c7;color:#ffffff;">⛶ 100%</button>
                <button onclick="adjustZoom(0.06)" style="background:#1e293b;color:#e2e8f0;border:1px solid #475569;">➕ Escala</button>
                <button onclick="toggleOrientation()" style="background:#4f46e5;color:#ffffff;">🔄 Girar</button>
                <button onclick="window.print()" style="background:#10b981;color:#052e16;font-size:12.5px;padding:8px 16px;">🖨️ Imprimir</button>
                <button onclick="window.close()" style="background:#334155;color:#ffffff;">✕ Cerrar</button>
              </div>
            </div>
            <div class="preview-stage" id="packing-print-stage">
              ${labelsHtml}
            </div>
            <script>
              var currentW = ${cfg.pageWidthMm};
              var currentH = ${cfg.pageHeightMm};
              var currentZoom = ${(cfg.scalePct / 100).toFixed(2)};
              var useAutoPageSize = true;

              function applyPageSize(w, h) {
                currentW = w;
                currentH = h;
                var screenStyle = document.getElementById('dynamic-screen-style');
                if (screenStyle) {
                  screenStyle.innerHTML = '@media screen { .qr-label-card { width: ' + currentW + 'mm; min-height: ' + Math.max(40, currentH - 6) + 'mm; } }';
                }
                var styleTag = document.getElementById('dynamic-page-style');
                if (styleTag) {
                  if (useAutoPageSize) {
                    styleTag.innerHTML = '@page { margin: 0mm !important; }';
                  } else {
                    styleTag.innerHTML = '@page { size: ' + currentW + 'mm ' + currentH + 'mm; margin: 0mm !important; }';
                  }
                }
                var dimInd = document.getElementById('dim-indicator');
                if (dimInd) dimInd.textContent = currentW + ' × ' + currentH + ' mm';
              }

              function changePaperSize(preset) {
                useAutoPageSize = (preset === 'auto_100x80');
                var map = {
                  'auto_100x80': [100, 80, 1.0],
                  '100x80': [100, 80, 1.0],
                  '100x50': [100, 50, 0.85],
                  '80x50': [80, 50, 0.8],
                  'half_letter': [216, 140, 1.2],
                  'letter': [216, 279, 1.25],
                  'a4': [210, 297, 1.25]
                };
                var target = map[preset] || [100, 80, 1.0];
                applyPageSize(target[0], target[1]);
                currentZoom = target[2];
                var stage = document.getElementById('packing-print-stage');
                if (stage) stage.style.zoom = currentZoom.toFixed(2);
              }

              function adjustZoom(delta) {
                currentZoom = Math.min(1.5, Math.max(0.6, Number(currentZoom) + delta));
                var stage = document.getElementById('packing-print-stage');
                if (stage) stage.style.zoom = currentZoom.toFixed(2);
              }

              function resetZoom() {
                currentZoom = 1.0;
                var stage = document.getElementById('packing-print-stage');
                if (stage) stage.style.zoom = '1';
              }

              function toggleOrientation() {
                useAutoPageSize = false;
                applyPageSize(currentH, currentW);
              }

              window.onload = function() {
                setTimeout(function() { window.print(); }, 250);
              };
            </script>
          </body>
        </html>
      `);
      printWindow.document.close();
      setPackingPrintConfig((prev) => ({ ...prev, isOpen: false }));
      return;
    }

    const tableRowsHtml = allPackages
      .map((pkg, pkgIdx) => {
        const items = pkg.items || [];
        const qrText = buildPackageQRText(targetList, pkg, pkgIdx, totalPackagesCount);
        const qrSvg = renderQRInlineSVG(qrText, 82);
        const tipo = String(pkg.tipoEmpaque || 'PAQUETE').toUpperCase();
        const numPadded = String(pkg.consecutivo || pkgIdx + 1).padStart(2, '0');

        return items
          .map((it, itemIdx) => {
            const isFirstRow = itemIdx === 0;
            const rowSpan = items.length;
            const cantBulto =
              Number(it.cantidadMostradaBulto ?? it.cantidadEnEsteBulto ?? it.cantidadEmpacada) ||
              1;
            const cantTotalItem =
              Number(it.cantidadTotalItem ?? it.cantidadTotalPedido) || cantBulto;

            return `
              <tr>
                ${
                  isFirstRow
                    ? `<td rowspan="${rowSpan}" style="border: 1px solid #94a3b8; padding: 8px; text-align: center; vertical-align: middle; background: #f8fafc;">
                        <div style="font-size: 14px; font-weight: 900; color: #0f172a;">${tipo} #${numPadded}</div>
                        <div style="font-size: 11px; font-weight: 800; color: #0284c7; margin-top: 2px;">Bulto ${pkgIdx + 1} de ${totalPackagesCount}</div>
                        <div style="font-size: 10px; font-weight: 900; color: #334155; margin-top: 2px;">${numeroEmpaqueDoc}</div>
                        ${pkg.observaciones ? `<div style="font-size: 10px; color: #b45309; margin-top: 4px; font-weight: 700;">Obs: ${pkg.observaciones}</div>` : ''}
                      </td>`
                    : ''
                }
                <td style="border: 1px solid #94a3b8; padding: 8px; font-family: monospace; font-weight: 800; font-size: 12px;">${it.codArticulo || 'S/C'}</td>
                <td style="border: 1px solid #94a3b8; padding: 8px; font-weight: 700; font-size: 12px;">${it.nombre || ''}</td>
                <td style="border: 1px solid #94a3b8; padding: 8px; text-align: center; font-weight: 900; font-size: 12px; background: #fefce8;">
                  ${cantBulto} de ${cantTotalItem} unds
                  ${it.subpaqueteLabel ? `<div style="font-size: 10px; color: #7c3aed; margin-top: 2px;">${it.subpaqueteLabel}</div>` : ''}
                </td>
                ${
                  isFirstRow
                    ? `<td rowspan="${rowSpan}" style="border: 1px solid #94a3b8; padding: 6px; text-align: center; vertical-align: middle;">
                        ${qrSvg}
                        <div style="font-size: 9px; font-family: monospace; font-weight: 800;">${codigoRemisionDoc} • #${targetList.pedidoNum}-B${numPadded}</div>
                      </td>`
                    : ''
                }
              </tr>
            `;
          })
          .join('');
      })
      .join('');

    printWindow.document.write(`
      <!DOCTYPE html>
      <html lang="es">
        <head>
          <meta charset="utf-8" />
          <title>Remisión Lista de Empaque (${numeroEmpaqueDoc} / ${codigoRemisionDoc}) - Pedido #${targetList.pedidoNum}</title>
          <style id="dynamic-page-style">
            @page {
              size: ${cfg.pageWidthMm}mm ${cfg.pageHeightMm}mm;
              margin: ${cfg.marginMm}mm !important;
            }
          </style>
          <style>
            * {
              box-sizing: border-box;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            html, body { font-family: Arial, sans-serif; margin: 0; padding: 0; background: #0f172a; color: #0f172a; }
            .no-print-bar {
              background: #0f172a;
              color: #f8fafc;
              padding: 10px 16px;
              display: flex;
              flex-wrap: wrap;
              justify-content: space-between;
              align-items: center;
              gap: 10px;
              border-bottom: 2px solid #334155;
              position: sticky;
              top: 0;
              z-index: 100;
            }
            .no-print-bar button, .no-print-bar select {
              border: none;
              padding: 7px 11px;
              border-radius: 8px;
              font-weight: 800;
              cursor: pointer;
              font-size: 11px;
              text-transform: uppercase;
            }
            .sheet-stage {
              width: ${cfg.pageWidthMm}mm;
              min-height: ${cfg.pageHeightMm}mm;
              margin: 18px auto;
              background: #ffffff;
              padding: 10mm;
              box-shadow: 0 12px 30px rgba(0,0,0,0.45);
              zoom: ${(cfg.scalePct / 100).toFixed(2)};
            }
            table { width: 100%; border-collapse: collapse; margin-top: 12px; }
            th { background: #0f172a; color: #fff; padding: 9px; font-size: 11px; text-transform: uppercase; border: 1px solid #0f172a; }
            @media print {
              html, body { background: #ffffff !important; }
              .no-print-bar { display: none !important; }
              .sheet-stage {
                width: 100% !important;
                min-height: 0 !important;
                margin: 0 !important;
                padding: 0 !important;
                box-shadow: none !important;
              }
            }
          </style>
        </head>
        <body>
          <div class="no-print-bar">
            <div>
              <div style="font-size:13px;font-weight:900;color:#38bdf8;">
                📄 REMISIÓN Y LISTA DE EMPAQUE OFICIAL (${numeroEmpaqueDoc} • ${codigoRemisionDoc}) — FORMATO: <span id="dim-indicator">${cfg.pageWidthMm} × ${cfg.pageHeightMm} mm</span>
              </div>
              <div style="font-size:11px;color:#cbd5e1;">
                Con Logo Oficial CDI, Código de Remisión (${codigoRemisionDoc}) y Número de Empaque (${numeroEmpaqueDoc}).
              </div>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
              <select onchange="changePaperSize(this.value)" style="background:#1e293b;color:#38bdf8;border:1px solid #475569;">
                <option value="letter" ${cfg.presetId === 'letter' ? 'selected' : ''}>📄 Hoja Carta (Láser)</option>
                <option value="a4" ${cfg.presetId === 'a4' ? 'selected' : ''}>📄 Hoja A4 (Láser)</option>
                <option value="half_letter" ${cfg.presetId === 'half_letter' ? 'selected' : ''}>📄 Media Carta (216×140)</option>
                <option value="100x80" ${cfg.presetId === '100x80' ? 'selected' : ''}>🏷️ Térmica 100×80 mm</option>
              </select>
              <button onclick="adjustZoom(-0.08)" style="background:#1e293b;color:#e2e8f0;border:1px solid #475569;">➖ Escala</button>
              <button onclick="adjustZoom(0.08)" style="background:#1e293b;color:#e2e8f0;border:1px solid #475569;">➕ Escala</button>
              <button onclick="toggleOrientation()" style="background:#4f46e5;color:#ffffff;">🔄 Girar</button>
              <button onclick="window.print()" style="background:#10b981;color:#052e16;font-size:12.5px;padding:8px 16px;">🖨️ Imprimir</button>
              <button onclick="window.close()" style="background:#334155;color:#ffffff;">✕ Cerrar</button>
            </div>
          </div>
          <div class="sheet-stage" id="packing-sheet-stage">
            <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #0f172a; padding-bottom: 10px; gap: 14px;">
              <div style="display: flex; align-items: center; gap: 14px;">
                <div style="flex-shrink: 0;">
                  ${buildCdiLogoHtml(72)}
                </div>
                <div>
                  <div style="font-size: 11px; font-weight: 900; color: #475569; letter-spacing: 0.04em;">
                    CDI DISEÑO EN EXHIBICIÓN • HOJA DE REMISIÓN Y LISTA DE EMPAQUE OFICIAL
                  </div>
                  <div style="font-size: 22px; font-weight: 900; margin-top: 2px; color: #0f172a;">
                    PEDIDO #${targetList.pedidoNum}
                  </div>
                  <div style="font-size: 13.5px; font-weight: 900; color: #1e293b;">
                    CLIENTE: ${targetList.cliente}
                  </div>
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 8px;">
                <div style="background: #0f172a; color: #ffffff; padding: 8px 12px; border-radius: 8px; text-align: right;">
                  <div style="font-size: 10px; font-weight: 900; color: #38bdf8; text-transform: uppercase;">
                    CÓDIGO DE REMISIÓN: <span style="color: #ffffff; font-size: 13px;">${codigoRemisionDoc}</span>
                  </div>
                  <div style="font-size: 10px; font-weight: 900; color: #fde047; text-transform: uppercase; margin-top: 3px;">
                    N° DE EMPAQUE: <span style="color: #ffffff; font-size: 13px;">${numeroEmpaqueDoc}</span>
                  </div>
                  <div style="font-size: 10px; font-weight: 800; color: #cbd5e1; margin-top: 3px;">
                    BULTOS FÍSICOS: <strong>${totalPackagesCount}</strong> • FECHA: ${new Date().toLocaleDateString('es-CO')}
                  </div>
                </div>
              </div>
            </div>

            <table>
              <thead>
                <tr>
                  <th style="width: 18%;">TIPO Y CONSECUTIVO</th>
                  <th style="width: 16%; text-align: left;">CÓDIGO</th>
                  <th style="width: 38%; text-align: left;">NOMBRE DEL PRODUCTO</th>
                  <th style="width: 16%;">CONTENIDO EN ESTE BULTO</th>
                  <th style="width: 12%;">QR INDIVIDUAL</th>
                </tr>
              </thead>
              <tbody>
                ${tableRowsHtml}
              </tbody>
            </table>

            <div style="margin-top: 32px; display: flex; justify-content: space-between; gap: 30px; font-size: 12px; font-weight: 700;">
              <div style="flex: 1; border-top: 1.5px solid #334155; padding-top: 6px; text-align: center;">
                ENTREGADO POR (ÁREA DE EMPAQUE)
              </div>
              <div style="flex: 1; border-top: 1.5px solid #334155; padding-top: 6px; text-align: center;">
                RECIBIDO EN DESPACHOS (EN ESPERA DE SALIDA)
              </div>
              <div style="flex: 1; border-top: 1.5px solid #334155; padding-top: 6px; text-align: center;">
                VERIFICACIÓN CLIENTE / INSTALACIÓN
              </div>
            </div>
          </div>
          <script>
            var currentW = ${cfg.pageWidthMm};
            var currentH = ${cfg.pageHeightMm};
            var currentZoom = ${(cfg.scalePct / 100).toFixed(2)};

            function applyPageSize(w, h) {
              currentW = w;
              currentH = h;
              var stage = document.getElementById('packing-sheet-stage');
              if (stage) {
                stage.style.width = currentW + 'mm';
                stage.style.minHeight = currentH + 'mm';
              }
              var styleTag = document.getElementById('dynamic-page-style');
              if (styleTag) {
                styleTag.innerHTML = '@page { size: ' + currentW + 'mm ' + currentH + 'mm; margin: 8mm !important; }';
              }
              var dimInd = document.getElementById('dim-indicator');
              if (dimInd) dimInd.textContent = currentW + ' × ' + currentH + ' mm';
            }

            function changePaperSize(preset) {
              var map = {
                'letter': [216, 279],
                'a4': [210, 297],
                'half_letter': [216, 140],
                '100x80': [100, 80]
              };
              var target = map[preset] || [216, 279];
              applyPageSize(target[0], target[1]);
            }

            function adjustZoom(delta) {
              currentZoom = Math.min(1.6, Math.max(0.6, Number(currentZoom) + delta));
              var stage = document.getElementById('packing-sheet-stage');
              if (stage) stage.style.zoom = currentZoom.toFixed(2);
            }

            function toggleOrientation() {
              applyPageSize(currentH, currentW);
            }

            window.onload = function() {
              setTimeout(function() { window.print(); }, 250);
            };
          </script>
        </body>
      </html>
    `);
    printWindow.document.close();
    setPackingPrintConfig((prev) => ({ ...prev, isOpen: false }));
  };

  const enrichedHistoryLists = useMemo(() => {
    if (isMinimized) return [];
    const q = debouncedHistorySearchTerm.trim().toUpperCase();
    return (packingLists || [])
      .map((list) => {
        const pedNum = String(list.pedidoNum || '').trim().toUpperCase();
        const plantOrdersForPed = (orders || []).filter(
          (o) => o && String(o.pedidoNum || '').trim().toUpperCase() === pedNum
        );

        const pendingOtherAreas = plantOrdersForPed.filter(
          (o) => !isOrderStrictlyInEmpaque(o) && !isOrderInDespachosOrDispatched(o)
        );
        const inEmpaqueNow = plantOrdersForPed.filter((o) => isOrderStrictlyInEmpaque(o));
        const inDespachosOrDone = plantOrdersForPed.filter((o) =>
          isOrderInDespachosOrDispatched(o)
        );

        const pkgCount = Array.isArray(list.packages) ? list.packages.length : 0;
        const totalPackedUnits = (list.packages || []).reduce(
          (acc, p) =>
            acc +
            (p.items || []).reduce(
              (s, it) =>
                s +
                (it.esSubpaqueteAdicional
                  ? 0
                  : Number(it.cantidadEnEsteBulto ?? it.cantidadEmpacada) || 0),
              0
            ),
          0
        );

        const isAutoCompleted =
          pkgCount > 0 &&
          inEmpaqueNow.length === 0 &&
          pendingOtherAreas.length === 0 &&
          inDespachosOrDone.length > 0 &&
          !list.reabiertaManual;

        const isTerminada = list.estadoLista === 'TERMINADA' || isAutoCompleted;

        return {
          ...list,
          estadoLista: isTerminada ? 'TERMINADA' : list.estadoLista,
          pkgCount,
          totalPackedUnits,
          totalPlantItems: plantOrdersForPed.length,
          pendingOtherAreasCount: pendingOtherAreas.length,
          inEmpaqueNowCount: inEmpaqueNow.length,
          inDespachosOrDoneCount: inDespachosOrDone.length,
          isTerminada
        };
      })
      .filter((item) => {
        if (historyStatusFilter === 'TERMINADAS' && !item.isTerminada) return false;
        if (historyStatusFilter === 'ACTIVAS' && item.isTerminada) return false;
        if (!debouncedHistorySearchTerm.trim()) return true;
        return matchesFlexibleSearch(debouncedHistorySearchTerm, [
          item.pedidoNum,
          item.cliente,
          item.estadoLista
        ]);
      });
  }, [packingLists, orders, debouncedHistorySearchTerm, historyStatusFilter, isMinimized]);

  // Si alguna lista activa ya tiene 100% de sus productos empacados y transferidos a Despachos (0 en Empaque y 0 por llegar),
  // actualizar su estado a TERMINADA y sincronizarla con la nube automáticamente.
  useEffect(() => {
    if (!packingLists || packingLists.length === 0 || !orders || orders.length === 0) return;

    const listsToFinalize = [];
    const updatedAll = packingLists.map((list) => {
      if (list.estadoLista === 'TERMINADA' || list.reabiertaManual) return list;
      const pedNum = String(list.pedidoNum || '').trim().toUpperCase();
      if (!pedNum) return list;
      const guardKey = `${pedNum}::${list.packages?.length || 0}`;
      if (autoFinalizedGuardRef.current.has(guardKey)) return list;
      const plantOrdersForPed = orders.filter(
        (o) => o && String(o.pedidoNum || '').trim().toUpperCase() === pedNum
      );
      if (plantOrdersForPed.length === 0) return list;

      const pendingOtherAreas = plantOrdersForPed.filter(
        (o) => !isOrderStrictlyInEmpaque(o) && !isOrderInDespachosOrDispatched(o)
      );
      const inEmpaqueNow = plantOrdersForPed.filter((o) => isOrderStrictlyInEmpaque(o));
      const inDespachosOrDone = plantOrdersForPed.filter((o) =>
        isOrderInDespachosOrDispatched(o)
      );
      const pkgCount = Array.isArray(list.packages) ? list.packages.length : 0;

      if (
        pkgCount > 0 &&
        inEmpaqueNow.length === 0 &&
        pendingOtherAreas.length === 0 &&
        inDespachosOrDone.length > 0
      ) {
        autoFinalizedGuardRef.current.add(guardKey);
        const closedObj = {
          ...list,
          id: `PACKLIST_PED_${pedNum}`,
          estadoLista: 'TERMINADA',
          fechaCierre: list.fechaCierre || new Date().toISOString(),
          actualizadoEn: new Date().toISOString()
        };
        listsToFinalize.push(closedObj);
        return closedObj;
      }
      return list;
    });

    if (listsToFinalize.length > 0) {
      setPackingLists(updatedAll);
      if (syncPackingListsBatchToSupabase) {
        syncPackingListsBatchToSupabase(listsToFinalize);
      } else {
        listsToFinalize.forEach((l) => syncPackingListToSupabase(l));
      }
    }
  }, [orders, packingLists, setPackingLists, syncPackingListToSupabase, syncPackingListsBatchToSupabase]);

  if (isMinimized) {
    return (
      <MinimizedWindowDock
        isMinimized={true}
        title="Lista de Empaque"
        subtitle={
          activePackingList
            ? `Pedido #${activePackingList.pedidoNum} • En segundo plano`
            : 'Bultos y QR en segundo plano'
        }
        icon={Package}
        accentClass="bg-[#1E293B] text-[#D4AF37]"
        onRestore={() => setIsMinimized(false)}
        onClose={() => setShowPackingListsModal(false)}
      />
    );
  }

  return (
    <>
      <div
        className={`fixed inset-0 bg-slate-900/75 z-[100] flex items-center justify-center overflow-hidden ${isMaximized ? 'p-0' : 'p-2 md:p-5'}`}
      >
        <div
          className={`bg-[#F4F5F7] dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden ${
            isMaximized
              ? 'w-screen h-screen rounded-none'
              : 'w-[90vw] h-[85vh] rounded-2xl shadow-xl'
          }`}
        >
          {/* CABECERA PRINCIPAL COMPACTA EN UNA SOLA FRANJA */}
          <div className="bg-white dark:bg-[#111827] border-b border-slate-200 dark:border-slate-800 px-4 py-2.5 flex items-center justify-between gap-2.5 flex-wrap shrink-0">
            {/* IZQUIERDA: LOGO + TÍTULO COMPACTO + BUSCADOR Y BOTÓN AGREGAR PEDIDO */}
            <div className="flex items-center gap-2.5 flex-wrap min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <CDILogo heightClass="h-7 w-auto" />
                <div className="h-5 w-px bg-slate-200 dark:bg-slate-700 hidden sm:block shrink-0" />
                <h2 className="text-sm sm:text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  Lista de Empaque
                </h2>
                <span className="hidden md:inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60">
                  QR
                </span>
              </div>

              <div className="flex items-center gap-1.5 relative">
                <div className="relative">
                  <div className="flex items-center h-8 bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 focus-within:border-[#2E435B] focus-within:ring-2 focus-within:ring-[#D4AF37]/25 transition-colors">
                    <Search size={14} className="text-slate-400 mr-1.5 shrink-0" />
                    <input
                      type="text"
                      value={searchPedidoInput}
                      onFocus={() => setShowNewListDropdown(true)}
                      onChange={(e) => {
                        setSearchPedidoInput(e.target.value);
                        setShowNewListDropdown(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && searchPedidoInput.trim()) {
                          handleCreateOrOpenPackingList(searchPedidoInput);
                        }
                      }}
                      placeholder="Buscar pedido en empaque..."
                      className="bg-transparent text-xs font-medium text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none w-36 sm:w-48 tabular-nums"
                    />
                    {searchPedidoInput && (
                      <button
                        type="button"
                        onClick={() => setSearchPedidoInput('')}
                        className="text-slate-400 hover:text-rose-500 ml-1 cursor-pointer"
                        title="Limpiar búsqueda"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>

                  {showNewListDropdown && (
                    <div className="absolute left-0 mt-1.5 w-80 sm:w-96 max-h-80 overflow-y-auto bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl z-50 p-2 custom-scrollbar">
                      <div className="flex items-center justify-between px-2 py-1.5 border-b border-slate-100 dark:border-slate-800 mb-1.5">
                        <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                          Pedidos en área Empaque ({filteredOrderSuggestions.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowNewListDropdown(false)}
                          className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                        >
                          Cerrar
                        </button>
                      </div>

                      {filteredOrderSuggestions.length === 0 ? (
                        <div className="p-3 text-xs text-slate-500 dark:text-slate-400 text-center">
                          No hay pedidos con productos actualmente en el área de Empaque.
                        </div>
                      ) : (
                        filteredOrderSuggestions.map((sug) => {
                          const alreadyOpen = activeWorkingLists.some(
                            (l) => l.pedidoNum === sug.pedidoNum
                          );
                          return (
                            <button
                              key={sug.pedidoNum}
                              type="button"
                              onClick={() =>
                                handleCreateOrOpenPackingList(sug.pedidoNum, sug.cliente)
                              }
                              className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800/60 last:border-b-0 cursor-pointer"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-semibold text-xs text-slate-900 dark:text-slate-100 tabular-nums">
                                    #{sug.pedidoNum}
                                  </span>
                                  <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 tabular-nums">
                                    {sug.empaqueItemsCount}/{sug.totalOrderItemsInPlant} en Empaque
                                  </span>
                                </div>
                                <div className="text-xs text-slate-600 dark:text-slate-400 truncate mt-0.5">
                                  {sug.cliente}
                                </div>
                              </div>
                              <span
                                className={`text-[11px] font-medium px-2.5 py-1 rounded-md shrink-0 ${
                                  alreadyOpen
                                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700'
                                    : 'bg-[#1E293B] text-white'
                                }`}
                              >
                                {alreadyOpen ? 'Abrir' : '+ Iniciar'}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setShowNewListDropdown((prev) => !prev)}
                  className="h-8 px-3 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] text-white text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 shadow-2xs"
                >
                  <Plus size={14} />
                  <span>Agregar pedido</span>
                </button>
              </div>
            </div>

            {/* DERECHA: SELECTOR DE VISTA + EN VIVO + CONTROLES DE VENTANA */}
            <div className="flex items-center gap-2 shrink-0 ml-auto">
              <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800/90 p-0.5 rounded-lg border border-slate-200 dark:border-slate-700">
                <button
                  type="button"
                  onClick={() => {
                    setConsultingClosedListId(null);
                    setMainViewTab('ACTIVAS');
                  }}
                  className={`h-7 px-2.5 rounded-md text-xs font-medium tabular-nums flex items-center gap-1.5 transition-all cursor-pointer ${
                    mainViewTab === 'ACTIVAS'
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Package size={13} />
                  <span>Mesa de trabajo ({activeWorkingLists.length})</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setConsultingClosedListId(null);
                    setMainViewTab('HISTORIAL');
                  }}
                  className={`h-7 px-2.5 rounded-md text-xs font-medium tabular-nums flex items-center gap-1.5 transition-all cursor-pointer ${
                    mainViewTab === 'HISTORIAL'
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <History size={13} />
                  <span>Historial ({(packingLists || []).length})</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (typeof window !== 'undefined') {
                      window.dispatchEvent(new CustomEvent('cdi-force-sync'));
                    }
                  }}
                  title="Sincronizar ahora mismo con todos los equipos de la planta"
                  className="h-7 px-2 rounded-md text-xs font-medium flex items-center gap-1 bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] hover:bg-emerald-100 dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60 transition-colors cursor-pointer"
                >
                  <RotateCcw size={12} />
                  <span className="hidden xl:inline">En vivo</span>
                </button>
              </div>

              <WindowControls
                isMaximized={isMaximized}
                onToggleMaximize={() => setIsMaximized((prev) => !prev)}
                onMinimize={() => setIsMinimized(true)}
                onClose={() => setShowPackingListsModal(false)}
              />
            </div>
          </div>

          {/* ==================================================================================== */}
          {/* VISTA 2: HISTORIAL DE LISTAS DE EMPAQUE CREADAS Y TERMINADAS                         */}
          {/* ==================================================================================== */}
          {mainViewTab === 'HISTORIAL' ? (
            <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3 custom-scrollbar">
              <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <History className="text-slate-500 dark:text-slate-400" size={16} />
                      <span>Historial de listas de empaque</span>
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Consulta listas elaboradas, revisa faltantes por llegar, reimprime documentos o reactiva una lista.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center h-8 bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 focus-within:border-[#2E435B]">
                      <Search size={14} className="text-slate-400 mr-1.5" />
                      <input
                        type="text"
                        value={historySearchTerm}
                        onChange={(e) => setHistorySearchTerm(e.target.value)}
                        placeholder="Buscar # pedido o cliente..."
                        className="bg-transparent text-xs font-medium text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none w-44 sm:w-52"
                      />
                    </div>

                    <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg border border-slate-200 dark:border-slate-700">
                      {[
                        { id: 'TODAS', label: `Todas (${(packingLists || []).length})` },
                        {
                          id: 'ACTIVAS',
                          label: `Activas (${activeWorkingLists.length})`
                        },
                        {
                          id: 'TERMINADAS',
                          label: `Terminadas (${
                            (packingLists || []).filter((l) => l.estadoLista === 'TERMINADA')
                              .length
                          })`
                        }
                      ].map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setHistoryStatusFilter(tab.id)}
                          className={`h-7 px-2.5 rounded-md text-xs font-medium tabular-nums transition-all cursor-pointer ${
                            historyStatusFilter === tab.id
                              ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {enrichedHistoryLists.length === 0 ? (
                  <div className="p-8 text-center rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800">
                    <History size={28} className="mx-auto mb-2 text-slate-400" />
                    <div className="text-sm font-medium text-slate-700 dark:text-slate-300">
                      No se encontraron listas de empaque con este filtro
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                    {enrichedHistoryLists.slice(0, visibleHistoryLimit).map((list) => (
                      <div
                        key={list.id}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 p-3.5 flex flex-col justify-between gap-3 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
                      >
                        <div className="space-y-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-sm font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                                  Pedido #{list.pedidoNum}
                                </span>
                                <span className="px-1.5 py-0.5 rounded text-[11px] font-mono font-medium bg-[#F1F5F9] text-[#334155] border border-[#E2E8F0] dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700">
                                  {list.numeroEmpaque || 'EMP-0001'}
                                </span>
                                <span className="px-1.5 py-0.5 rounded text-[11px] font-mono font-medium bg-[#F1F5F9] text-[#334155] border border-[#E2E8F0] dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700">
                                  {list.codigoRemision || 'REM-0001'}
                                </span>
                              </div>
                              <div className="text-xs font-medium text-slate-700 dark:text-slate-300 truncate mt-1">
                                {list.cliente}
                              </div>
                            </div>

                            <div className="flex flex-col items-end gap-1 shrink-0">
                              {list.isTerminada ? (
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60">
                                  <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" />
                                  Terminada
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#FFFBEB] text-[#92400E] border border-[#FDE68A] dark:bg-amber-950/45 dark:text-amber-300 dark:border-amber-800/60">
                                  <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B]" />
                                  Activa
                                </span>
                              )}
                              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                                {list.pkgCount} {list.pkgCount === 1 ? 'bulto QR' : 'bultos QR'}
                              </span>
                            </div>
                          </div>

                          <div className="grid grid-cols-3 gap-2 bg-white dark:bg-[#111827] p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 text-center">
                            <div>
                              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                Empacadas
                              </div>
                              <div className="text-xs font-bold text-emerald-700 dark:text-emerald-400 mt-0.5 tabular-nums">
                                {list.totalPackedUnits} unds
                              </div>
                            </div>
                            <div>
                              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                En Empaque
                              </div>
                              <div className="text-xs font-bold text-amber-700 dark:text-amber-400 mt-0.5 tabular-nums">
                                {list.inEmpaqueNowCount} prod
                              </div>
                            </div>
                            <div>
                              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                Por llegar
                              </div>
                              <div
                                className={`text-xs font-bold mt-0.5 tabular-nums ${
                                  list.pendingOtherAreasCount > 0
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : 'text-emerald-700 dark:text-emerald-400'
                                }`}
                              >
                                {list.pendingOtherAreasCount} prod
                              </div>
                            </div>
                          </div>

                          <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-between gap-2">
                            <span className="truncate">
                              {list.actualizadoEn
                                ? new Date(list.actualizadoEn).toLocaleString('es-CO')
                                : 'Reciente'}
                            </span>
                            <span className="shrink-0">Por: {list.creadoPor || 'Empaque'}</span>
                          </div>
                        </div>

                        <div className="pt-2.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleOpenOrConsultFromHistory(list)}
                            className="flex-1 h-8 px-2.5 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] text-white font-medium text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                          >
                            <Eye size={13} />
                            <span>{list.isTerminada ? 'Consultar' : 'Continuar'}</span>
                          </button>

                          {list.isTerminada && (
                            <button
                              type="button"
                              onClick={() => handleReopenPackingList(list)}
                              className="h-8 px-2.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/60 font-medium text-xs flex items-center gap-1 cursor-pointer transition-colors"
                              title="Reactivar lista de empaque como Activa"
                            >
                              <RotateCcw size={13} />
                              <span>Reactivar</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => handlePrint('LISTA_COMPLETA', null, list)}
                            className="h-8 w-8 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 flex items-center justify-center cursor-pointer transition-colors"
                            title="Imprimir Lista de Empaque Oficial"
                          >
                            <Printer size={14} />
                          </button>

                          <button
                            type="button"
                            onClick={() => handlePrint('ROTULOS_QR', null, list)}
                            className="h-8 w-8 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 flex items-center justify-center cursor-pointer transition-colors"
                            title="Imprimir Etiquetas QR de esta Lista"
                          >
                            <QrCode size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                    {enrichedHistoryLists.length > visibleHistoryLimit && (
                      <div className="col-span-full flex justify-center pt-1">
                        <button
                          type="button"
                          onClick={() => setVisibleHistoryLimit((prev) => prev + 24)}
                          className="h-8 px-4 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium text-xs cursor-pointer transition-colors"
                        >
                          Cargar más listas ({enrichedHistoryLists.length - visibleHistoryLimit} restantes)
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* ==================================================================================== */
            /* VISTA 1: MESA DE TRABAJO DE LISTAS DE EMPAQUE ACTIVAS                                */
            /* ==================================================================================== */
            <>
              <div className="bg-white/95 dark:bg-[#111827]/95 border-b border-slate-200 dark:border-slate-800 px-4 py-2 shrink-0">
                <div className={`flex items-center justify-between ${isTabsExpanded ? 'mb-1.5' : ''}`}>
                  <button
                    type="button"
                    onClick={() => setIsTabsExpanded(!isTabsExpanded)}
                    className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  >
                    <FolderOpen size={14} className="text-slate-500 dark:text-slate-400" />
                    <span className="tabular-nums">
                      Listas en mesa de trabajo ({activeWorkingLists.length})
                    </span>
                    {isTabsExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>

                  {activePackingList && !isTabsExpanded && (
                    <span className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-xs tabular-nums">
                      Activa: #{activePackingList.pedidoNum} · {activePackingList.cliente}
                    </span>
                  )}
                </div>

                {isTabsExpanded && (
                  <div className="flex items-center gap-2 overflow-x-auto pb-0.5 custom-scrollbar">
                    {activeWorkingLists.length === 0 ? (
                      <div className="text-xs text-slate-500 dark:text-slate-400 py-1.5 px-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700">
                        No hay listas abiertas. Selecciona un pedido en{' '}
                        <strong className="font-semibold text-slate-700 dark:text-slate-200">
                          Agregar pedido
                        </strong>{' '}
                        o revisa el{' '}
                        <strong className="font-semibold text-slate-700 dark:text-slate-200">
                          Historial
                        </strong>
                        .
                      </div>
                    ) : (
                      activeWorkingLists.map((list) => {
                        const isActive =
                          !consultingClosedListId && activePackingList?.id === list.id;
                        const pkgCount = Array.isArray(list.packages) ? list.packages.length : 0;

                        return (
                          <div
                            key={list.id}
                            onClick={() => {
                              setConsultingClosedListId(null);
                              setActiveListId(list.id);
                            }}
                            className={`group cursor-pointer rounded-lg px-3 py-1.5 border text-xs transition-all flex items-center gap-2 shrink-0 ${
                              isActive
                                ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100 shadow-2xs'
                                : 'bg-white dark:bg-slate-900/70 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-600'
                            }`}
                          >
                            <span className="font-semibold tabular-nums">#{list.pedidoNum}</span>
                            <span
                              className={`truncate max-w-[130px] ${
                                isActive
                                  ? 'text-slate-200 dark:text-slate-600'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                              title={list.cliente}
                            >
                              {list.cliente}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[11px] font-medium tabular-nums ${
                                isActive
                                  ? 'bg-white/15 text-white dark:bg-slate-900/10 dark:text-slate-800'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {pkgCount} {pkgCount === 1 ? 'bulto' : 'bultos'}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => handleDeletePackingList(list, e)}
                              title="Eliminar esta lista de empaque"
                              className={`p-0.5 rounded transition-colors cursor-pointer ${
                                isActive
                                  ? 'text-slate-300 hover:text-rose-300 dark:text-slate-500 dark:hover:text-rose-600'
                                  : 'text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                              }`}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {!activePackingList ? (
                <div className="flex-1 flex flex-col items-center justify-center p-6 text-center overflow-y-auto">
                  <div className="w-12 h-12 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 dark:text-slate-400 mb-3">
                    <Package size={24} />
                  </div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 mb-1">
                    Pedidos disponibles en área de Empaque
                  </h3>
                  <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-lg mb-5">
                    Selecciona un pedido para organizar bultos con QR y monitorear los ítems pendientes por llegar de planta.
                  </p>
                  {eligibleEmpaqueOrdersSummary.length === 0 ? (
                    <div className="px-4 py-3 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300 max-w-md">
                      Actualmente no hay productos en el área de Empaque. Puedes consultar listas anteriores en la pestaña{' '}
                      <strong className="font-semibold">Historial</strong>.
                    </div>
                  ) : (
                    <div className="flex flex-wrap justify-center gap-2.5 max-w-3xl">
                      {eligibleEmpaqueOrdersSummary.map((sug) => (
                        <button
                          key={sug.pedidoNum}
                          type="button"
                          onClick={() =>
                            handleCreateOrOpenPackingList(sug.pedidoNum, sug.cliente)
                          }
                          className="px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#111827] hover:bg-slate-50 dark:hover:bg-slate-800/80 border border-slate-200 dark:border-slate-800 hover:border-slate-400 transition-all text-left cursor-pointer min-w-[200px]"
                        >
                          <div className="font-bold text-sm text-slate-900 dark:text-slate-100 tabular-nums">
                            Pedido #{sug.pedidoNum}
                          </div>
                          <div className="text-xs font-medium text-slate-600 dark:text-slate-300 truncate max-w-[210px]">
                            {sug.cliente}
                          </div>
                          <div className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 mt-1 tabular-nums">
                            {sug.empaqueItemsCount}/{sug.totalOrderItemsInPlant} en Empaque ({sug.empaqueTotalUnits} unds)
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex-1 min-h-0 flex flex-col">
                  {/* CABECERA COMPACTA DEL PEDIDO ACTIVO + 4 KPIS + BARRA DE ETAPAS */}
                  <div className="shrink-0 bg-white dark:bg-[#111827] border-b border-slate-200 dark:border-slate-800 px-4 py-2.5 space-y-2">
                    {consultingClosedListId && activePackingList.estadoLista === 'TERMINADA' && (
                      <div className="bg-slate-100 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 text-slate-700 dark:text-slate-200 font-medium">
                          <Eye size={14} className="text-slate-500 shrink-0" />
                          <span>
                            Consultando lista cerrada del historial (Pedido #{activePackingList.pedidoNum})
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setConsultingClosedListId(null);
                            setMainViewTab('HISTORIAL');
                          }}
                          className="h-7 px-2.5 rounded-md bg-white dark:bg-slate-700 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 font-medium text-xs cursor-pointer hover:bg-slate-50"
                        >
                          ← Volver al historial
                        </button>
                      </div>
                    )}

                    {/* BARRA DE RESUMEN EN UNA SOLA LÍNEA LIMPIA */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <span className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                          Pedido #{activePackingList.pedidoNum}
                        </span>
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-mono font-medium bg-[#F1F5F9] text-[#334155] border border-[#E2E8F0] dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700">
                          {activePackingList.numeroEmpaque || 'EMP-0001'}
                        </span>
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-mono font-medium bg-[#F1F5F9] text-[#334155] border border-[#E2E8F0] dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700">
                          {activePackingList.codigoRemision || 'REM-0001'}
                        </span>
                        <span
                          className="text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300 truncate max-w-[220px] sm:max-w-[300px]"
                          title={activePackingList.cliente}
                        >
                          {activePackingList.cliente}
                        </span>
                        {activePackingList.estadoLista === 'TERMINADA' ? (
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" />
                            Terminada
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#FFFBEB] text-[#92400E] border border-[#FDE68A] dark:bg-amber-950/45 dark:text-amber-300 dark:border-amber-800/60">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B]" />
                            Activa
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {completedEmpaqueProductsReadyForDispatch.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              handleTransferToDespachos(
                                completedEmpaqueProductsReadyForDispatch
                              )
                            }
                            className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <Truck size={14} />
                            <span className="tabular-nums">
                              Transferir ({completedEmpaqueProductsReadyForDispatch.length})
                            </span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => handlePrint('ROTULOS_QR')}
                          className="h-8 px-3 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <QrCode size={14} />
                          <span className="tabular-nums">
                            Etiquetas QR ({(activePackingList.packages || []).length})
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handlePrint('LISTA_COMPLETA')}
                          className="h-8 px-3 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <Printer size={14} />
                          <span>Imprimir lista</span>
                        </button>

                        {activePackingList.estadoLista === 'TERMINADA' ? (
                          <button
                            type="button"
                            onClick={() => handleReopenPackingList(activePackingList)}
                            className="h-8 px-3 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/60 font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <RotateCcw size={14} />
                            <span>Reactivar</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={handleAttemptClosePackingList}
                            className="h-8 px-3 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] text-white font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                            title="Verifica si el pedido está completo o si aún faltan productos por despachar"
                          >
                            <CheckCircle2 size={14} />
                            <span>Cerrar lista</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* 4 TARJETAS KPI DELGADAS */}
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
                      <div className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                            Total pedido
                          </div>
                          <div className="flex items-baseline gap-1.5 mt-0.5">
                            <span className="text-base font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                              {orderPanorama.totalOrderItemsCount} prod
                            </span>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              · {orderPanorama.totalOrderUnitsCount} unds
                            </span>
                          </div>
                        </div>
                        <Package className="text-slate-400 shrink-0" size={18} />
                      </div>

                      <button
                        type="button"
                        onClick={() => setActiveStageTab('ETAPA_3')}
                        className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 hover:border-emerald-300 dark:hover:border-emerald-700 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                            Empacados / Despachos
                          </div>
                          <div className="flex items-baseline gap-1.5 mt-0.5">
                            <span className="text-base font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                              {orderPanorama.packedOrDispatchedItemsCount +
                                completedEmpaqueProductsReadyForDispatch.length}{' '}
                              prod
                            </span>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              · {(activePackingList.packages || []).length} bultos ({packingStats.totalUnidadesEmpacadas} u)
                            </span>
                          </div>
                        </div>
                        <CheckCircle className="text-emerald-600 dark:text-emerald-400 shrink-0" size={18} />
                      </button>

                      <button
                        type="button"
                        onClick={() => setActiveStageTab('ETAPA_1')}
                        className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 hover:border-amber-300 dark:hover:border-amber-700 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                            En área Empaque
                          </div>
                          <div className="flex items-baseline gap-1.5 mt-0.5">
                            <span className="text-base font-bold text-amber-700 dark:text-amber-400 tabular-nums">
                              {pendingEmpaqueProducts.length} prod
                            </span>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              · {packingStats.totalUnidadesPendientes} por empacar
                            </span>
                          </div>
                        </div>
                        <Calculator className="text-amber-600 dark:text-amber-400 shrink-0" size={18} />
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setIsPendingArrivalExpanded(true);
                          setActiveStageTab('ETAPA_2');
                        }}
                        className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                          orderPanorama.pendingArrivalItems.length > 0
                            ? 'bg-rose-50/60 dark:bg-rose-950/25 border-rose-200 dark:border-rose-800/60 hover:border-rose-300'
                            : 'bg-slate-50/70 dark:bg-slate-900/50 border-slate-200 dark:border-slate-800 hover:border-emerald-300'
                        }`}
                        title="Ver productos pendientes por llegar de planta"
                      >
                        <div className="min-w-0">
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                            Por llegar de planta
                          </div>
                          <div className="flex items-baseline gap-1.5 mt-0.5">
                            <span
                              className={`text-base font-bold tabular-nums ${
                                orderPanorama.pendingArrivalItems.length > 0
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {orderPanorama.pendingArrivalItems.length} prod
                            </span>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {orderPanorama.pendingArrivalItems.length > 0
                                ? `· ${orderPanorama.pendingByAreaList.length} área(s)`
                                : '· 100% en Empaque'}
                            </span>
                          </div>
                        </div>
                        <MapPin
                          className={`shrink-0 ${
                            orderPanorama.pendingArrivalItems.length > 0
                              ? 'text-rose-500 dark:text-rose-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                          size={18}
                        />
                      </button>
                    </div>

                    {/* BARRA DE PROGRESO FINA */}
                    <div className="w-full bg-slate-200 dark:bg-slate-800 h-1.5 rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all duration-300 ${
                          packingStats.pctUnidades === 100 ? 'bg-emerald-500' : 'bg-[#D4AF37]'
                        }`}
                        style={{ width: `${packingStats.pctUnidades}%` }}
                      />
                    </div>
                  </div>

                  {/* BARRA DE NAVEGACIÓN POR ETAPAS (TABS / STEPPER COMPACTO) */}
                  <div className="shrink-0 bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 px-4 py-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setActiveStageTab('ETAPA_1')}
                        className={`h-8 px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-all cursor-pointer border ${
                          activeStageTab === 'ETAPA_1'
                            ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100 shadow-2xs'
                            : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300'
                        }`}
                      >
                        <span>Etapa 1 · Pendientes por empacar</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[11px] font-semibold tabular-nums ${
                            activeStageTab === 'ETAPA_1'
                              ? 'bg-white/20 text-white dark:bg-slate-900/15 dark:text-slate-900'
                              : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                          }`}
                        >
                          {pendingEmpaqueProducts.length}
                        </span>
                        {completedEmpaqueProductsReadyForDispatch.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 tabular-nums">
                            +{completedEmpaqueProductsReadyForDispatch.length} listos
                          </span>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setIsPendingArrivalExpanded(true);
                          setActiveStageTab('ETAPA_2');
                        }}
                        className={`h-8 px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-all cursor-pointer border ${
                          activeStageTab === 'ETAPA_2'
                            ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100 shadow-2xs'
                            : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300'
                        }`}
                      >
                        <span>Etapa 2 · Por llegar de planta</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[11px] font-semibold tabular-nums ${
                            activeStageTab === 'ETAPA_2'
                              ? 'bg-white/20 text-white dark:bg-slate-900/15 dark:text-slate-900'
                              : orderPanorama.pendingArrivalItems.length > 0
                              ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                              : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                          }`}
                        >
                          {orderPanorama.pendingArrivalItems.length}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setActiveStageTab('ETAPA_3')}
                        className={`h-8 px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-all cursor-pointer border ${
                          activeStageTab === 'ETAPA_3'
                            ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100 shadow-2xs'
                            : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300'
                        }`}
                      >
                        <span>Etapa 3 · Bultos y QR generados</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[11px] font-semibold tabular-nums ${
                            activeStageTab === 'ETAPA_3'
                              ? 'bg-white/20 text-white dark:bg-slate-900/15 dark:text-slate-900'
                              : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                          }`}
                        >
                          {(activePackingList.packages || []).length}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setActiveStageTab('TODAS')}
                        className={`h-8 px-2.5 rounded-lg text-xs font-medium transition-all cursor-pointer border ${
                          activeStageTab === 'TODAS'
                            ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
                            : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300'
                        }`}
                      >
                        Ver todo
                      </button>
                    </div>

                    {(activeStageTab === 'ETAPA_1' || activeStageTab === 'TODAS') && (
                      <div className="flex items-center h-8 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 focus-within:border-[#2E435B]">
                        <Search size={13} className="text-slate-400 mr-1.5 shrink-0" />
                        <input
                          type="text"
                          value={filterProductSearch}
                          onChange={(e) => setFilterProductSearch(e.target.value)}
                          placeholder="Filtrar producto o código..."
                          className="bg-transparent text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none w-44 sm:w-56"
                        />
                        {filterProductSearch && (
                          <button
                            type="button"
                            onClick={() => setFilterProductSearch('')}
                            className="text-slate-400 hover:text-rose-500 ml-1 cursor-pointer"
                          >
                            <X size={12} />
                          </button>
                        )}
                      </div>
                    )}

                    {activeStageTab === 'ETAPA_2' && (
                      <div className="flex items-center h-8 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 focus-within:border-[#2E435B]">
                        <Search size={13} className="text-slate-400 mr-1.5 shrink-0" />
                        <input
                          type="text"
                          value={pendingArrivalSearch}
                          onChange={(e) => setPendingArrivalSearch(e.target.value)}
                          placeholder="Buscar producto o área..."
                          className="bg-transparent text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none w-44 sm:w-56"
                        />
                        {pendingArrivalSearch && (
                          <button
                            type="button"
                            onClick={() => setPendingArrivalSearch('')}
                            className="text-slate-400 hover:text-rose-500 ml-1 cursor-pointer"
                          >
                            <X size={12} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* CONTENEDOR PRINCIPAL AMPLIO DE ETAPAS */}
                  <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3 custom-scrollbar">

                  {/* ==================================================================================== */}
                  {/* ETAPA 1: PRODUCTOS EN ÁREA 'EMPAQUE' PENDIENTES POR ASIGNAR A BULTOS / GUACALES      */}
                  {/* ==================================================================================== */}
                  {(activeStageTab === 'ETAPA_1' || activeStageTab === 'TODAS') && (
                    <div className="space-y-3">
                      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                        <div className="px-4 py-2.5 bg-slate-50/80 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Calculator size={15} className="text-amber-600 dark:text-amber-400" />
                            <h3 className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                              Etapa 1 · Pendientes en área Empaque ({pendingEmpaqueProducts.length})
                            </h3>
                          </div>
                          {activeStageTab === 'TODAS' && (
                            <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {packingStats.totalUnidadesPendientes} unds por empacar
                            </span>
                          )}
                        </div>

                        <div className="p-3 space-y-2.5">
                          {pendingEmpaqueProducts.length === 0 ? (
                            <div className="p-6 rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 text-center space-y-1.5">
                              <CheckCircle size={28} className="text-emerald-600 dark:text-emerald-400 mx-auto" />
                              <div className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                                No hay productos pendientes por empacar en Empaque
                              </div>
                              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xl mx-auto">
                                Todos los productos ingresados al área de Empaque ya tienen sus bultos generados.
                                {orderPanorama.pendingArrivalItems.length > 0 && (
                                  <span className="block mt-1.5 text-rose-600 dark:text-rose-400 font-medium">
                                    Faltan {orderPanorama.pendingArrivalItems.length} producto(s) por llegar desde otras áreas de planta.{' '}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setIsPendingArrivalExpanded(true);
                                        setActiveStageTab('ETAPA_2');
                                      }}
                                      className="underline font-semibold cursor-pointer"
                                    >
                                      Ver Etapa 2
                                    </button>
                                  </span>
                                )}
                              </p>
                            </div>
                          ) : (
                            <>
                              {pendingEmpaqueProducts.slice(0, visibleEmpaqueItemsLimit).map((prod) => {
                                const calc = itemCalculators[prod.itemKey] || {
                                  openPanel: null,
                                  mode: 'LOTES_IGUALES',
                                  tipoEmpaque: 'Paquete',
                                  numBultos: 1,
                                  undsPorBulto: prod.cantidadPendiente,
                                  numSubpaquetes: 2,
                                  unidadesParaSubpaquetes: 1,
                                  manualQty: prod.cantidadPendiente,
                                  targetPkgId: 'NUEVO',
                                  observaciones: ''
                                };

                                const numBultos = Math.max(0, Math.floor(Number(calc.numBultos) || 0));
                                const undsPorBulto = Math.max(
                                  0,
                                  Math.floor(Number(calc.undsPorBulto) || 0)
                                );
                                const manualQty = Math.max(0, Math.floor(Number(calc.manualQty) || 0));
                                const numSubpaquetes = Math.max(
                                  2,
                                  Math.floor(Number(calc.numSubpaquetes) || 2)
                                );

                                const totalUnitsToAssign =
                                  calc.openPanel === 'SUBPAQUETES'
                                    ? Math.max(
                                        1,
                                        Math.min(
                                          prod.cantidadPendiente,
                                          Math.floor(Number(calc.unidadesParaSubpaquetes) || 1)
                                        )
                                      )
                                    : calc.openPanel === 'AGRUPACION_MANUAL'
                                    ? manualQty
                                    : numBultos * undsPorBulto;

                                const exceedsBalance = totalUnitsToAssign > prod.cantidadPendiente;
                                const isZeroOrInvalid = totalUnitsToAssign <= 0;
                                const isValidMath = !exceedsBalance && !isZeroOrInvalid;

                                return (
                                  <div
                                    key={prod.itemKey}
                                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-3 space-y-2.5 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
                                  >
                                    {/* FILA SUPERIOR COMPACTA */}
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                                        <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded-md bg-[#F1F5F9] text-[#334155] border border-[#E2E8F0] dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 tabular-nums shrink-0">
                                          {prod.codArticulo}
                                        </span>
                                        <span className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                                          {prod.nombre}
                                        </span>
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60 shrink-0">
                                          <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" />
                                          Empaque
                                        </span>
                                      </div>

                                      <div className="flex items-center gap-2 shrink-0 text-xs tabular-nums">
                                        <span className="text-slate-500 dark:text-slate-400">
                                          Empacado:{' '}
                                          <strong className="font-semibold text-slate-800 dark:text-slate-200">
                                            {prod.cantidadEmpacada}/{prod.cantidadTotalPedido}
                                          </strong>
                                        </span>
                                        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#FFFBEB] text-[#92400E] border border-[#FDE68A] dark:bg-amber-950/45 dark:text-amber-300 dark:border-amber-800/60">
                                          Pendiente: {prod.cantidadPendiente}
                                        </span>
                                      </div>
                                    </div>

                                    {/* FILA INFERIOR DE CONTROLES COMPACTOS */}
                                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <select
                                          aria-label="Tipo de embalaje"
                                          value={calc.tipoEmpaque}
                                          onChange={(e) =>
                                            updateItemCalc(prod.itemKey, {
                                              tipoEmpaque: e.target.value
                                            })
                                          }
                                          className="h-8 bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 cursor-pointer focus:outline-none focus:border-[#2E435B]"
                                        >
                                          <option value="Paquete">Paquete</option>
                                          <option value="Guacal">Guacal</option>
                                          <option value="Caja">Caja</option>
                                          <option value="Estiba">Estiba</option>
                                        </select>

                                        <input
                                          type="text"
                                          value={calc.observaciones}
                                          onChange={(e) =>
                                            updateItemCalc(prod.itemKey, {
                                              observaciones: e.target.value
                                            })
                                          }
                                          placeholder="Nota / observación (opcional)..."
                                          className="h-8 bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 w-44 sm:w-56 focus:outline-none focus:border-[#2E435B]"
                                        />
                                      </div>

                                      {/* GRUPO DE BOTONES PROPORCIONADOS */}
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleGenerateBultosForItem(prod, {
                                              mode: 'LOTES_IGUALES',
                                              numBultos: 1,
                                              undsPorBulto: prod.cantidadPendiente
                                            })
                                          }
                                          className="h-8 px-2.5 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] text-white font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer tabular-nums"
                                          title={`Empacar todo en 1 ${calc.tipoEmpaque}`}
                                        >
                                          <QrCode size={13} />
                                          <span>Empacar todo ({prod.cantidadPendiente})</span>
                                        </button>

                                        {prod.cantidadPendiente > 1 && prod.cantidadPendiente <= 50 && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              handleGenerateBultosForItem(prod, {
                                                mode: 'LOTES_IGUALES',
                                                numBultos: prod.cantidadPendiente,
                                                undsPorBulto: 1
                                              })
                                            }
                                            className="h-8 px-2.5 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer tabular-nums"
                                            title={`Generar ${prod.cantidadPendiente} bultos de 1 unidad cada uno`}
                                          >
                                            <SplitSquareVertical size={13} />
                                            <span>1 por und ({prod.cantidadPendiente})</span>
                                          </button>
                                        )}

                                        {prod.cantidadPendiente > 1 && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              const defaultUndsPorPaquete =
                                                prod.cantidadPendiente >= 10
                                                  ? Math.ceil(prod.cantidadPendiente / 2)
                                                  : 1;
                                              const defaultPaquetes = Math.max(
                                                1,
                                                Math.floor(prod.cantidadPendiente / defaultUndsPorPaquete)
                                              );
                                              updateItemCalc(prod.itemKey, {
                                                openPanel:
                                                  calc.openPanel === 'LOTES_IGUALES'
                                                    ? null
                                                    : 'LOTES_IGUALES',
                                                mode: 'LOTES_IGUALES',
                                                numBultos: defaultPaquetes,
                                                undsPorBulto: defaultUndsPorPaquete
                                              });
                                            }}
                                            className={`h-8 px-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer ${
                                              calc.openPanel === 'LOTES_IGUALES'
                                                ? 'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-700'
                                                : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                                            }`}
                                          >
                                            <SplitSquareVertical size={13} />
                                            <span>Fraccionar</span>
                                          </button>
                                        )}

                                        <button
                                          type="button"
                                          onClick={() =>
                                            updateItemCalc(prod.itemKey, {
                                              openPanel:
                                                calc.openPanel === 'SUBPAQUETES' ? null : 'SUBPAQUETES',
                                              mode: 'SUBPAQUETES',
                                              numSubpaquetes: calc.numSubpaquetes || 2,
                                              unidadesParaSubpaquetes: 1
                                            })
                                          }
                                          className={`h-8 px-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer ${
                                            calc.openPanel === 'SUBPAQUETES'
                                              ? 'bg-purple-100 text-purple-900 border-purple-300 dark:bg-purple-950/60 dark:text-purple-200 dark:border-purple-700'
                                              : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                                          }`}
                                          title="Separar un producto grande desarmado en subpaquetes con QR individual"
                                        >
                                          <Boxes size={13} />
                                          <span>Subpaquetes</span>
                                        </button>

                                        <button
                                          type="button"
                                          onClick={() =>
                                            updateItemCalc(prod.itemKey, {
                                              openPanel:
                                                calc.openPanel === 'AGRUPACION_MANUAL'
                                                  ? null
                                                  : 'AGRUPACION_MANUAL',
                                              mode: 'AGRUPACION_MANUAL'
                                            })
                                          }
                                          className={`h-8 px-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer ${
                                            calc.openPanel === 'AGRUPACION_MANUAL'
                                              ? 'bg-sky-100 text-sky-900 border-sky-300 dark:bg-sky-950/60 dark:text-sky-200 dark:border-sky-700'
                                              : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                                          }`}
                                        >
                                          <Layers size={13} />
                                          <span>Agrupar mixto</span>
                                        </button>
                                      </div>
                                    </div>

                                    {/* PANEL DESPLEGABLE 1: SEPARAR EN SUBPAQUETES */}
                                    {calc.openPanel === 'SUBPAQUETES' && (
                                      <div className="bg-purple-50/70 dark:bg-purple-950/25 border border-purple-200 dark:border-purple-800/60 rounded-xl p-3 space-y-2.5 animate-in fade-in duration-150">
                                        <div className="flex items-center justify-between gap-2">
                                          <div className="text-xs font-semibold text-purple-900 dark:text-purple-200 flex items-center gap-1.5">
                                            <Boxes size={14} />
                                            <span>Dividir producto en múltiples subpaquetes con QR individual</span>
                                          </div>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              updateItemCalc(prod.itemKey, { openPanel: null })
                                            }
                                            className="h-6 px-2 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-rose-600 cursor-pointer"
                                          >
                                            Ocultar
                                          </button>
                                        </div>

                                        <p className="text-xs text-slate-600 dark:text-slate-300">
                                          Se generará 1 etiqueta QR por cada parte (Subpaquete 1 de N, 2 de N...).
                                        </p>

                                        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                                          <div className="md:col-span-3">
                                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                                              Cantidad de subpaquetes
                                            </label>
                                            <input
                                              type="number"
                                              min={2}
                                              max={50}
                                              value={calc.numSubpaquetes ?? 2}
                                              onChange={(e) =>
                                                updateItemCalc(prod.itemKey, {
                                                  numSubpaquetes: e.target.value,
                                                  mode: 'SUBPAQUETES'
                                                })
                                              }
                                              className="w-full h-8 bg-white dark:bg-slate-900 border border-purple-300 dark:border-purple-700 rounded-lg px-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100 text-center tabular-nums focus:outline-none"
                                            />
                                          </div>

                                          <div className="md:col-span-5">
                                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                                              Detalle de partes (opcional)
                                            </label>
                                            <input
                                              type="text"
                                              value={calc.observaciones}
                                              onChange={(e) =>
                                                updateItemCalc(prod.itemKey, {
                                                  observaciones: e.target.value
                                                })
                                              }
                                              placeholder="Ej. Base + Cuerpo + Vidrios..."
                                              className="w-full h-8 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 text-xs text-slate-800 dark:text-slate-100 focus:outline-none"
                                            />
                                          </div>

                                          <div className="md:col-span-4">
                                            <button
                                              type="button"
                                              onClick={() =>
                                                handleGenerateBultosForItem(prod, {
                                                  mode: 'SUBPAQUETES'
                                                })
                                              }
                                              className="w-full h-8 px-3 rounded-lg bg-purple-600 hover:bg-purple-700 text-white font-medium text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors tabular-nums"
                                            >
                                              <QrCode size={13} />
                                              <span>Generar {numSubpaquetes} subpaquetes QR</span>
                                            </button>
                                          </div>
                                        </div>
                                      </div>
                                    )}

                                    {/* PANEL DESPLEGABLE 2: FRACCIONAR EN LOTES */}
                                    {calc.openPanel === 'LOTES_IGUALES' && (
                                      <div className="bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-800/60 rounded-xl p-3 space-y-2.5 animate-in fade-in duration-150">
                                        <div className="flex items-center justify-between gap-2">
                                          <div className="text-xs font-semibold text-amber-900 dark:text-amber-200 flex items-center gap-1.5 tabular-nums">
                                            <SplitSquareVertical size={14} />
                                            <span>
                                              Fraccionar {prod.cantidadPendiente} unidades en varios bultos
                                            </span>
                                          </div>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              updateItemCalc(prod.itemKey, { openPanel: null })
                                            }
                                            className="h-6 px-2 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-rose-600 cursor-pointer"
                                          >
                                            Ocultar
                                          </button>
                                        </div>

                                        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                                          <div className="md:col-span-4">
                                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                                              Unidades por bulto
                                            </label>
                                            <input
                                              type="number"
                                              min={1}
                                              max={prod.cantidadPendiente}
                                              value={calc.undsPorBulto}
                                              onChange={(e) => {
                                                const valUnds = Math.max(
                                                  1,
                                                  Math.floor(Number(e.target.value) || 1)
                                                );
                                                const autoPackages = Math.max(
                                                  1,
                                                  Math.floor(prod.cantidadPendiente / valUnds)
                                                );
                                                updateItemCalc(prod.itemKey, {
                                                  undsPorBulto: e.target.value,
                                                  numBultos: autoPackages,
                                                  mode: 'LOTES_IGUALES'
                                                });
                                              }}
                                              className="w-full h-8 bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 rounded-lg px-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100 text-center tabular-nums focus:outline-none"
                                            />
                                          </div>

                                          <div className="md:col-span-4">
                                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                                              Cantidad de bultos
                                            </label>
                                            <input
                                              type="number"
                                              min={1}
                                              max={prod.cantidadPendiente}
                                              value={calc.numBultos}
                                              onChange={(e) =>
                                                updateItemCalc(prod.itemKey, {
                                                  numBultos: e.target.value,
                                                  mode: 'LOTES_IGUALES'
                                                })
                                              }
                                              className="w-full h-8 bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 rounded-lg px-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100 text-center tabular-nums focus:outline-none"
                                            />
                                          </div>

                                          <div className="md:col-span-4">
                                            <button
                                              type="button"
                                              disabled={!isValidMath}
                                              onClick={() =>
                                                handleGenerateBultosForItem(prod, {
                                                  mode: 'LOTES_IGUALES'
                                                })
                                              }
                                              className={`w-full h-8 px-3 rounded-lg font-medium text-xs flex items-center justify-center gap-1.5 transition-colors tabular-nums ${
                                                isValidMath
                                                  ? 'bg-[#1E293B] hover:bg-[#0F172A] text-white cursor-pointer'
                                                  : 'bg-rose-100 text-rose-700 border border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 cursor-not-allowed'
                                              }`}
                                            >
                                              <QrCode size={13} />
                                              <span>
                                                Generar {numBultos} × {undsPorBulto} u ({totalUnitsToAssign} u)
                                              </span>
                                            </button>
                                          </div>
                                        </div>

                                        <div className="text-xs">
                                          {exceedsBalance ? (
                                            <span className="text-rose-600 dark:text-rose-400 font-medium flex items-center gap-1.5">
                                              <AlertTriangle size={14} />
                                              Intentas asignar {totalUnitsToAssign} unidades ({numBultos} ×{' '}
                                              {undsPorBulto}), pero el saldo disponible es de{' '}
                                              {prod.cantidadPendiente}.
                                            </span>
                                          ) : (
                                            <span className="text-slate-600 dark:text-slate-300 tabular-nums">
                                              Se crearán{' '}
                                              <strong className="font-semibold text-slate-900 dark:text-slate-100">
                                                {numBultos} bultos QR
                                              </strong>{' '}
                                              de {undsPorBulto} unds cada uno. Saldo restante:{' '}
                                              <strong className="font-semibold">
                                                {prod.cantidadPendiente - totalUnitsToAssign} unds
                                              </strong>
                                              .
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                    )}

                                    {/* PANEL DESPLEGABLE 3: AGRUPACIÓN MANUAL EN CAJA MIXTA */}
                                    {calc.openPanel === 'AGRUPACION_MANUAL' && (
                                      <div className="bg-sky-50/70 dark:bg-sky-950/25 border border-sky-200 dark:border-sky-800/60 rounded-xl p-3 space-y-2.5 animate-in fade-in duration-150">
                                        <div className="flex items-center justify-between gap-2">
                                          <div className="text-xs font-semibold text-sky-900 dark:text-sky-200 flex items-center gap-1.5">
                                            <Layers size={14} />
                                            <span>Agrupar en caja o guacal mixto</span>
                                          </div>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              updateItemCalc(prod.itemKey, { openPanel: null })
                                            }
                                            className="h-6 px-2 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-rose-600 cursor-pointer"
                                          >
                                            Ocultar
                                          </button>
                                        </div>

                                        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                                          <div className="md:col-span-5">
                                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                                              Destino del empaque
                                            </label>
                                            <select
                                              value={calc.targetPkgId || 'NUEVO'}
                                              onChange={(e) =>
                                                updateItemCalc(prod.itemKey, {
                                                  targetPkgId: e.target.value,
                                                  mode: 'AGRUPACION_MANUAL'
                                                })
                                              }
                                              className="w-full h-8 bg-white dark:bg-slate-900 border border-sky-300 dark:border-sky-700 rounded-lg px-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 focus:outline-none"
                                            >
                                              <option value="NUEVO">
                                                + Crear nuevo bulto / caja mixta
                                              </option>
                                              {(activePackingList.packages || []).map((p, idx) => (
                                                <option key={p.id} value={p.id}>
                                                  Agregar a {p.codigoPaquete} (Bulto {idx + 1} ·{' '}
                                                  {(p.items || []).length} ítems)
                                                </option>
                                              ))}
                                            </select>
                                          </div>

                                          <div className="md:col-span-3">
                                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                                              Unidades a incluir
                                            </label>
                                            <input
                                              type="number"
                                              min={1}
                                              max={prod.cantidadPendiente}
                                              value={calc.manualQty}
                                              onChange={(e) =>
                                                updateItemCalc(prod.itemKey, {
                                                  manualQty: e.target.value,
                                                  mode: 'AGRUPACION_MANUAL'
                                                })
                                              }
                                              className="w-full h-8 bg-white dark:bg-slate-900 border border-sky-300 dark:border-sky-700 rounded-lg px-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100 text-center tabular-nums focus:outline-none"
                                            />
                                          </div>

                                          <div className="md:col-span-4">
                                            <button
                                              type="button"
                                              disabled={!isValidMath}
                                              onClick={() =>
                                                handleGenerateBultosForItem(prod, {
                                                  mode: 'AGRUPACION_MANUAL'
                                                })
                                              }
                                              className={`w-full h-8 px-3 rounded-lg font-medium text-xs flex items-center justify-center gap-1.5 transition-colors tabular-nums ${
                                                isValidMath
                                                  ? 'bg-sky-600 hover:bg-sky-700 text-white cursor-pointer'
                                                  : 'bg-rose-100 text-rose-700 border border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 cursor-not-allowed'
                                              }`}
                                            >
                                              <Plus size={13} />
                                              <span>
                                                {calc.targetPkgId && calc.targetPkgId !== 'NUEVO'
                                                  ? `Incluir ${manualQty} unds en bulto`
                                                  : `Crear bulto mixto (${manualQty} unds)`}
                                              </span>
                                            </button>
                                          </div>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                              {pendingEmpaqueProducts.length > visibleEmpaqueItemsLimit && (
                                <button
                                  type="button"
                                  onClick={() => setVisibleEmpaqueItemsLimit((prev) => prev + 25)}
                                  className="w-full h-8 px-4 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium text-xs cursor-pointer transition-colors"
                                >
                                  Mostrar más productos ({pendingEmpaqueProducts.length - visibleEmpaqueItemsLimit} restantes)
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </div>

                      {/* PRODUCTOS 100% EMPACADOS LISTOS PARA TRANSFERIR A DESPACHOS */}
                      {completedEmpaqueProductsReadyForDispatch.length > 0 && (
                        <div className="bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/60 rounded-xl p-3 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <PackageCheck size={16} className="text-emerald-600 dark:text-emerald-400" />
                              <div>
                                <h3 className="text-xs sm:text-sm font-semibold text-emerald-900 dark:text-emerald-200 tabular-nums">
                                  Listos para transferir a Despachos ({completedEmpaqueProductsReadyForDispatch.length})
                                </h3>
                                <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                                  Ítems con 100% de unidades asignadas a bultos/QR.
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                handleTransferToDespachos(completedEmpaqueProductsReadyForDispatch)
                              }
                              className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
                            >
                              <Truck size={14} />
                              <span>Transferir todos a Despachos</span>
                            </button>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                            {completedEmpaqueProductsReadyForDispatch.map((item) => (
                              <div
                                key={item.itemKey}
                                className="p-2.5 rounded-lg bg-white dark:bg-[#111827] border border-emerald-200 dark:border-emerald-800/50 flex items-center justify-between gap-2"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 tabular-nums">
                                      {item.codArticulo}
                                    </span>
                                    <span className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
                                      {item.nombre}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium mt-0.5 tabular-nums">
                                    Empacado: {item.cantidadEmpacada}/{item.cantidadTotalPedido} unds ({item.bultosGenerados} bultos QR)
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleTransferToDespachos([item])}
                                  className="h-7 px-2.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-medium text-[11px] flex items-center gap-1 shrink-0 transition-colors cursor-pointer"
                                >
                                  <span>Pasar</span>
                                  <ArrowRight size={12} />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ==================================================================================== */}
                  {/* ETAPA 2: PRODUCTOS DEL PEDIDO PENDIENTES POR LLEGAR A EMPAQUE Y SU ÁREA EN PLANTA    */}
                  {/* ==================================================================================== */}
                  {(activeStageTab === 'ETAPA_2' || activeStageTab === 'TODAS') && (
                    <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      <div
                        onClick={() => {
                          if (activeStageTab === 'TODAS') {
                            setIsPendingArrivalExpanded(!isPendingArrivalExpanded);
                          }
                        }}
                        className={`px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/80 dark:bg-slate-900/60 ${
                          activeStageTab === 'TODAS' ? 'cursor-pointer' : ''
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <MapPin
                            size={15}
                            className={
                              orderPanorama.pendingArrivalItems.length > 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-emerald-600 dark:text-emerald-400'
                            }
                          />
                          <div>
                            <h3 className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                              Etapa 2 · Pendientes por llegar a Empaque ({orderPanorama.pendingArrivalItems.length} de {orderPanorama.totalOrderItemsCount})
                            </h3>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              {orderPanorama.pendingArrivalItems.length > 0
                                ? `Recibidos en Empaque/Despachos: ${orderPanorama.inEmpaqueOrDispatchedCount} · Faltan ${orderPanorama.pendingArrivalItems.length} producto(s) por llegar.`
                                : `Todos los ${orderPanorama.totalOrderItemsCount} productos del Pedido #${activePackingList.pedidoNum} ya llegaron a Empaque/Despachos.`}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border tabular-nums ${
                              orderPanorama.pendingArrivalItems.length > 0
                                ? 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA] dark:bg-rose-950/45 dark:text-rose-300 dark:border-rose-800/60'
                                : 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0] dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                orderPanorama.pendingArrivalItems.length > 0
                                  ? 'bg-[#EF4444]'
                                  : 'bg-[#10B981]'
                              }`}
                            />
                            {orderPanorama.pendingArrivalItems.length > 0
                              ? `${orderPanorama.pendingArrivalItems.length} pendientes`
                              : '0 pendientes en planta'}
                          </span>
                          {activeStageTab === 'TODAS' &&
                            (isPendingArrivalExpanded ? (
                              <ChevronUp size={15} className="text-slate-400" />
                            ) : (
                              <ChevronDown size={15} className="text-slate-400" />
                            ))}
                        </div>
                      </div>

                      {(activeStageTab === 'ETAPA_2' || isPendingArrivalExpanded) && (
                        <div className="p-3 space-y-2.5">
                          {orderPanorama.pendingArrivalItems.length === 0 ? (
                            <div className="p-5 rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 text-center">
                              <CheckCircle size={26} className="text-emerald-600 dark:text-emerald-400 mx-auto mb-1.5" />
                              <div className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-100">
                                Pedido 100% recibido en Empaque / Despachos
                              </div>
                              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                No quedan productos rezagados en otras áreas de la planta.
                              </p>
                            </div>
                          ) : (
                            <>
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setSelectedPendingAreaFilter('TODAS')}
                                    className={`h-7 px-2.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer tabular-nums ${
                                      selectedPendingAreaFilter === 'TODAS'
                                        ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900'
                                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300'
                                    }`}
                                  >
                                    Todas ({orderPanorama.pendingArrivalItems.length})
                                  </button>

                                  {orderPanorama.pendingByAreaList.map((areaStat) => (
                                    <button
                                      key={areaStat.area}
                                      type="button"
                                      onClick={() => setSelectedPendingAreaFilter(areaStat.area)}
                                      className={`h-7 px-2.5 rounded-lg text-xs font-medium border transition-colors flex items-center gap-1 cursor-pointer tabular-nums ${
                                        selectedPendingAreaFilter === areaStat.area
                                          ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900'
                                          : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300'
                                      }`}
                                    >
                                      <MapPin size={12} />
                                      <span>
                                        {areaStat.area}: {areaStat.itemsCount} ({areaStat.unitsCount} u)
                                      </span>
                                    </button>
                                  ))}
                                </div>

                                {activeStageTab === 'TODAS' && (
                                  <input
                                    type="text"
                                    value={pendingArrivalSearch}
                                    onChange={(e) => setPendingArrivalSearch(e.target.value)}
                                    placeholder="Buscar producto o área..."
                                    className="h-7 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#2E435B]"
                                  />
                                )}
                              </div>

                              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                                <table className="w-full border-collapse text-left">
                                  <thead>
                                    <tr className="bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                                      <th className="py-2 px-3 w-36">Código</th>
                                      <th className="py-2 px-3">Producto pendiente</th>
                                      <th className="py-2 px-3 w-28 text-center">Cantidad</th>
                                      <th className="py-2 px-3 w-52">Área actual en planta</th>
                                      <th className="py-2 px-3 w-52">Estado / Seguimiento</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                                    {filteredPendingArrivalItems.slice(0, visiblePendingArrivalLimit).map((it) => (
                                      <tr
                                        key={it.id}
                                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                                      >
                                        <td className="py-2 px-3 font-mono font-semibold text-slate-700 dark:text-slate-200 tabular-nums">
                                          {it.codArticulo}
                                        </td>
                                        <td className="py-2 px-3 font-medium text-slate-800 dark:text-slate-100">
                                          {it.nombre}
                                        </td>
                                        <td className="py-2 px-3 text-center font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                                          {it.cantidad} unds
                                        </td>
                                        <td className="py-2 px-3">
                                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FEF2F2] text-[#991B1B] border border-[#FECACA] dark:bg-rose-950/45 dark:text-rose-300 dark:border-rose-800/60 font-medium text-[11px]">
                                            <MapPin size={11} />
                                            {it.areaActual}
                                          </span>
                                        </td>
                                        <td className="py-2 px-3 text-slate-600 dark:text-slate-300">
                                          <div className="flex items-center gap-1.5">
                                            <Clock size={12} className="text-amber-600 dark:text-amber-400 shrink-0" />
                                            <span>{it.estadoDetalle}</span>
                                          </div>
                                        </td>
                                      </tr>
                                    ))}
                                    {filteredPendingArrivalItems.length > visiblePendingArrivalLimit && (
                                      <tr>
                                        <td colSpan={5} className="p-2.5 text-center">
                                          <button
                                            type="button"
                                            onClick={() => setVisiblePendingArrivalLimit((prev) => prev + 25)}
                                            className="h-7 px-3 rounded-md bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-medium text-xs cursor-pointer transition-colors"
                                          >
                                            Mostrar más pendientes ({filteredPendingArrivalItems.length - visiblePendingArrivalLimit} restantes)
                                          </button>
                                        </td>
                                      </tr>
                                    )}
                                  </tbody>
                                </table>
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* ==================================================================================== */}
                  {/* ETAPA 3: BULTOS FÍSICOS GENERADOS Y CÓDIGOS QR INDIVIDUALES                          */}
                  {/* ==================================================================================== */}
                  {(activeStageTab === 'ETAPA_3' || activeStageTab === 'TODAS') && (
                    <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      <div className="px-4 py-2.5 bg-slate-50/80 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <FileText size={15} className="text-emerald-600 dark:text-emerald-400" />
                          <h3 className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                            Etapa 3 · Bultos físicos y códigos QR ({(activePackingList.packages || []).length})
                          </h3>
                        </div>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          Cada bulto cuenta con consecutivo (Bulto X de N) y etiqueta QR individual
                        </span>
                      </div>

                      {(activePackingList.packages || []).length === 0 ? (
                        <div className="p-6 text-center space-y-2">
                          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                            Aún no se han generado bultos para este pedido. Asigna unidades desde la Etapa 1.
                          </p>
                          {activeStageTab === 'ETAPA_3' && pendingEmpaqueProducts.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setActiveStageTab('ETAPA_1')}
                              className="h-8 px-3 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] text-white text-xs font-medium cursor-pointer"
                            >
                              Ir a Etapa 1 ({pendingEmpaqueProducts.length} pendientes)
                            </button>
                          )}
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full border-collapse text-left">
                            <thead>
                              <tr className="bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                                <th className="py-2 px-3 w-48">Bulto y consecutivo</th>
                                <th className="py-2 px-3 w-36">Código</th>
                                <th className="py-2 px-3">Producto y observaciones</th>
                                <th className="py-2 px-3 w-44 text-center">Cantidad</th>
                                <th className="py-2 px-3 w-52 text-center">QR y acciones</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                              {(activePackingList.packages || []).slice(0, visiblePackagesLimit).map((pkg, pkgIdx) => {
                                const items = Array.isArray(pkg.items) ? pkg.items : [];
                                const totalPackages = (activePackingList.packages || []).length;
                                const qrPayload = buildPackageQRText(
                                  activePackingList,
                                  pkg,
                                  pkgIdx,
                                  totalPackages
                                );
                                const tipoUpper = String(pkg.tipoEmpaque || 'PAQUETE').toUpperCase();
                                const numPadded = String(pkg.consecutivo || pkgIdx + 1).padStart(
                                  2,
                                  '0'
                                );

                                return items.map((item, itemIdx) => {
                                  const isFirstItemOfPkg = itemIdx === 0;
                                  const rowSpanCount = items.length;
                                  const cantBulto =
                                    Number(
                                      item.cantidadMostradaBulto ??
                                        item.cantidadEnEsteBulto ??
                                        item.cantidadEmpacada
                                    ) || 1;
                                  const cantTotalItem =
                                    Number(item.cantidadTotalItem ?? item.cantidadTotalPedido) ||
                                    cantBulto;

                                  return (
                                    <tr
                                      key={`${pkg.id}_${itemIdx}`}
                                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                                    >
                                      {isFirstItemOfPkg && (
                                        <td
                                          rowSpan={rowSpanCount}
                                          className="py-2.5 px-3 border-r border-slate-100 dark:border-slate-800 align-top bg-slate-50/40 dark:bg-slate-900/30"
                                        >
                                          <div className="flex flex-col gap-1">
                                            <div className="inline-flex items-center gap-1.5 flex-wrap">
                                              <span className="px-2 py-0.5 rounded-md bg-[#1E293B] text-white dark:bg-slate-100 dark:text-slate-900 font-semibold text-xs tabular-nums">
                                                {tipoUpper} #{numPadded}
                                              </span>
                                              <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-medium text-[11px] tabular-nums">
                                                {pkgIdx + 1} de {totalPackages}
                                              </span>
                                            </div>
                                            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                                              ID: {pkg.codigoUnicoPedido || `${activePackingList.pedidoNum}-B${numPadded}`}
                                            </div>
                                            {pkg.observaciones && (
                                              <div className="text-[11px] bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-300 px-2 py-1 rounded-md mt-0.5">
                                                Nota: {pkg.observaciones}
                                              </div>
                                            )}
                                          </div>
                                        </td>
                                      )}

                                      <td className="py-2.5 px-3 font-mono font-semibold text-slate-700 dark:text-slate-200 align-middle tabular-nums">
                                        {item.codArticulo || 'S/C'}
                                      </td>

                                      <td className="py-2.5 px-3 font-medium text-slate-800 dark:text-slate-100 align-middle">
                                        <div>{item.nombre}</div>
                                        <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                          {item.subpaqueteLabel && (
                                            <span className="inline-block px-2 py-0.5 rounded text-[11px] font-medium bg-purple-50 text-purple-800 border border-purple-200 dark:bg-purple-950/50 dark:text-purple-300 dark:border-purple-800/60">
                                              {item.subpaqueteLabel}
                                            </span>
                                          )}
                                          {item.transferidoADespachos ? (
                                            <span className="inline-block px-2 py-0.5 rounded text-[11px] font-medium bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60">
                                              Transferido a Despachos
                                            </span>
                                          ) : (
                                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                              En Empaque
                                            </span>
                                          )}
                                        </div>
                                      </td>

                                      <td className="py-2.5 px-3 text-center align-middle">
                                        <div className="inline-flex flex-col items-center">
                                          <span className="px-2.5 py-0.5 rounded-full bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60 font-semibold text-xs tabular-nums">
                                            {cantBulto} de {cantTotalItem} unds
                                          </span>
                                          {item.subpaqueteLabel && (
                                            <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                              {item.subpaqueteLabel}
                                            </span>
                                          )}
                                          {items.length > 1 && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                handleRemoveItemFromPackage(pkg.id, itemIdx)
                                              }
                                              className="text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:underline mt-1 cursor-pointer"
                                            >
                                              Quitar de este bulto
                                            </button>
                                          )}
                                        </div>
                                      </td>

                                      {isFirstItemOfPkg && (
                                        <td
                                          rowSpan={rowSpanCount}
                                          className="py-2.5 px-3 border-l border-slate-100 dark:border-slate-800 align-middle text-center bg-slate-50/30 dark:bg-slate-900/20"
                                        >
                                          <div className="flex flex-wrap items-center justify-center gap-1.5">
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setQrPreviewPkg({
                                                  pkg,
                                                  pkgIdx,
                                                  totalPackages,
                                                  qrPayload
                                                })
                                              }
                                              className="h-7 px-2.5 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center gap-1 transition-colors cursor-pointer"
                                              title="Ver e imprimir el Código QR individual de este bulto"
                                            >
                                              <QrCode size={13} />
                                              <span>Ver QR</span>
                                            </button>

                                            <button
                                              type="button"
                                              onClick={() => handlePrint('ROTULOS_QR', pkg)}
                                              className="h-7 px-2.5 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] text-white text-xs font-medium flex items-center gap-1 transition-colors cursor-pointer"
                                              title="Imprimir etiqueta QR de este bulto"
                                            >
                                              <Printer size={13} />
                                              <span>Etiqueta</span>
                                            </button>

                                            <button
                                              type="button"
                                              onClick={() => handleDeletePackage(pkg.id)}
                                              className="h-7 w-7 rounded-lg bg-white dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-slate-500 hover:text-rose-600 border border-slate-300 dark:border-slate-700 hover:border-rose-300 flex items-center justify-center transition-colors cursor-pointer"
                                              title="Eliminar este bulto"
                                            >
                                              <Trash2 size={13} />
                                            </button>
                                          </div>
                                        </td>
                                      )}
                                    </tr>
                                  );
                                });
                              })}
                              {(activePackingList.packages || []).length > visiblePackagesLimit && (
                                <tr>
                                  <td colSpan={5} className="p-3 text-center">
                                    <button
                                      type="button"
                                      onClick={() => setVisiblePackagesLimit((prev) => prev + 20)}
                                      className="h-8 px-4 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium text-xs cursor-pointer transition-colors"
                                    >
                                      Cargar más bultos ({(activePackingList.packages || []).length - visiblePackagesLimit} restantes)
                                    </button>
                                  </td>
                                </tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* ==================================================================================== */}
        {/* NOTIFICACIÓN ROJA, GRANDE Y VISIBLE AL INTENTAR CERRAR LISTA CON PRODUCTOS FALTANTES */}
        {/* ==================================================================================== */}
        {incompleteCloseWarningModal && (
          <div className="fixed inset-0 bg-slate-950/85 z-[140] flex items-center justify-center p-4 animate-in fade-in duration-150">
            <div className="bg-red-950 border-4 border-red-500 rounded-3xl max-w-2xl w-full p-6 md:p-8 shadow-2xl text-white space-y-5 animate-in zoom-in-95 duration-150">
              <div className="flex items-center gap-4 border-b border-red-500/40 pb-4">
                <div className="w-16 h-16 rounded-2xl bg-red-600 text-white flex items-center justify-center shrink-0 shadow-lg border-2 border-red-300">
                  <AlertOctagon size={40} strokeWidth={2.5} />
                </div>
                <div>
                  <span className="px-3 py-1 rounded-full text-xs font-black uppercase bg-red-500 text-white tracking-wider">
                    ALERTA PREVENTIVA DE EMPAQUE Y DESPACHOS
                  </span>
                  <h3 className="text-xl md:text-2xl font-black uppercase tracking-tight text-white mt-1">
                    ¡AÚN FALTAN PRODUCTOS DE ESTE PEDIDO POR DESPACHAR!
                  </h3>
                </div>
              </div>

              <div className="bg-red-900/60 border-2 border-red-400/50 rounded-2xl p-4 space-y-3">
                <p className="text-base font-bold text-red-100 leading-relaxed">
                  El <strong className="text-amber-300">PEDIDO #{incompleteCloseWarningModal.pedidoNum}</strong> ({incompleteCloseWarningModal.cliente}) tiene un total de{' '}
                  <strong className="text-white underline">
                    {incompleteCloseWarningModal.totalPedidoItems} productos
                  </strong>
                  , pero todavía faltan{' '}
                  <strong className="text-amber-300 text-lg">
                    {incompleteCloseWarningModal.totalFaltantes} producto(s)
                  </strong>{' '}
                  por completar el proceso de empaque y despacho:
                </p>

                <div className="space-y-2.5 text-sm md:text-base font-bold bg-black/30 p-4 rounded-xl border border-red-400/30">
                  {incompleteCloseWarningModal.faltanPorLlegarCount > 0 && (
                    <div className="flex items-start gap-2 text-amber-300">
                      <span>•</span>
                      <span>
                        <strong>
                          {incompleteCloseWarningModal.faltanPorLlegarCount} producto(s) aún NO han llegado al área de Empaque
                        </strong>{' '}
                        (Ubicados actualmente en:{' '}
                        {incompleteCloseWarningModal.areasSummary
                          .map((a) => `${a.area} [${a.itemsCount}]`)
                          .join(', ')}
                        ).
                      </span>
                    </div>
                  )}

                  {incompleteCloseWarningModal.faltanPorEmpacarCount > 0 && (
                    <div className="flex items-start gap-2 text-red-200">
                      <span>•</span>
                      <span>
                        <strong>
                          {incompleteCloseWarningModal.faltanPorEmpacarCount} producto(s) están en el área de Empaque
                        </strong>{' '}
                        pero aún tienen unidades sin asignar a bultos/QR.
                      </span>
                    </div>
                  )}

                  {incompleteCloseWarningModal.faltanPorPasarADespachosCount > 0 && (
                    <div className="flex items-start gap-2 text-emerald-300">
                      <span>•</span>
                      <span>
                        <strong>
                          {incompleteCloseWarningModal.faltanPorPasarADespachosCount} producto(s) ya tienen bultos QR
                        </strong>{' '}
                        pero aún no han sido transferidos a Despachos.
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="bg-amber-500/20 border-2 border-amber-400 rounded-2xl p-4 text-sm md:text-base font-black text-amber-200 leading-relaxed">
                📌 PROTECCIÓN DE LISTA DE EMPAQUE (DESPACHO PARCIAL PERMITIDO):
                <span className="block font-bold text-white mt-1">
                  Puedes despachar hoy los productos que ya están empacados ({incompleteCloseWarningModal.bultosCount} bultos QR). Al darle clic en &quot;ACEPTAR&quot;, el progreso queda guardado pero{' '}
                  <u className="text-amber-300 font-black">
                    LA LISTA DE EMPAQUE NO SE CIERRA COMO TERMINADA SINO QUE PERMANECE ACTIVA
                  </u>{' '}
                  para que puedas empacar los productos restantes cuando lleguen.
                </span>
              </div>

              <button
                type="button"
                autoFocus
                onClick={() => setIncompleteCloseWarningModal(null)}
                className="w-full py-4 px-6 rounded-2xl bg-red-600 hover:bg-red-500 active:scale-98 text-white font-black uppercase tracking-widest text-base md:text-lg shadow-xl border-2 border-white/40 transition-all cursor-pointer"
              >
                ACEPTAR (MANTENER LISTA DE EMPAQUE ACTIVA)
              </button>
            </div>
          </div>
        )}

        {/* MODAL DE VISTA AMPLIADA DEL CÓDIGO QR DEL BULTO FÍSICO */}
        {qrPreviewPkg && activePackingList && (
          <div
            className="fixed inset-0 bg-slate-900/75 z-[120] flex items-center justify-center p-4"
            onClick={() => setQrPreviewPkg(null)}
          >
            <div
              className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-700 rounded-2xl max-w-md w-full p-5 shadow-2xl text-center space-y-3.5"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2.5">
                <div className="text-left">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                    Etiqueta QR individual · Bulto {qrPreviewPkg.pkgIdx + 1} de{' '}
                    {qrPreviewPkg.totalPackages}
                  </span>
                  <h4 className="text-base font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                    Pedido #{activePackingList.pedidoNum} · {qrPreviewPkg.pkg.codigoPaquete}
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={() => setQrPreviewPkg(null)}
                  className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-800 dark:hover:text-white cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="flex justify-center py-1">
                <QRCodeSVG
                  value={qrPreviewPkg.qrPayload}
                  size={210}
                  className="shadow-md border border-slate-200"
                />
              </div>

              <div className="bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 text-left">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Payload del QR (visible al escanear este bulto):
                </div>
                <pre className="text-xs font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed break-all">
                  {qrPreviewPkg.qrPayload}
                </pre>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => handlePrint('ROTULOS_QR', qrPreviewPkg.pkg)}
                  className="flex-1 h-9 px-3 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] text-white font-medium text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Printer size={14} /> Imprimir etiqueta QR
                </button>
                <button
                  type="button"
                  onClick={() => setQrPreviewPkg(null)}
                  className="h-9 px-4 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium text-xs cursor-pointer hover:bg-slate-50"
                >
                  Cerrar
                </button>
              </div>
            </div>
          </div>
        )}

        {/* MODAL CONFIGURADOR DE IMPRESIÓN DE EMPAQUE (ETIQUETAS TÉRMICAS 100×80 O HOJA CARTA / A4 LÁSER) */}
        {packingPrintConfig.isOpen && (
          <div
            className="fixed inset-0 bg-slate-900/75 z-[140] flex items-center justify-center p-3 sm:p-5 animate-fade-in"
            onClick={() => setPackingPrintConfig((prev) => ({ ...prev, isOpen: false }))}
          >
            <div
              className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-700 rounded-2xl max-w-2xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-4 py-3 bg-white dark:bg-[#111827] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                    <Printer size={18} />
                  </div>
                  <div>
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      Configuración de impresión · Empaque
                    </span>
                    <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100">
                      {packingPrintConfig.mode === 'ROTULOS_QR'
                        ? 'Imprimir etiquetas QR de bultos'
                        : 'Imprimir lista de empaque'}
                    </h3>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPackingPrintConfig((prev) => ({ ...prev, isOpen: false }))}
                  className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-800 dark:hover:text-white cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>

              {/* Pestañas para alternar entre Etiquetas QR y Lista Completa */}
              <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setPackingPrintConfig((prev) => ({
                      ...prev,
                      mode: 'ROTULOS_QR',
                      presetId: '100x80',
                      orientation: 'landscape',
                      marginMm: 1.5
                    }))
                  }
                  className={`h-8 px-3 rounded-lg text-xs font-medium cursor-pointer border transition-colors ${
                    packingPrintConfig.mode === 'ROTULOS_QR'
                      ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900'
                      : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                  }`}
                >
                  Etiquetas QR ({packingPrintConfig.singlePkg ? '1 bulto' : 'Todos'})
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setPackingPrintConfig((prev) => ({
                      ...prev,
                      mode: 'LISTA_COMPLETA',
                      presetId: 'letter',
                      orientation: 'portrait',
                      marginMm: 8
                    }))
                  }
                  className={`h-8 px-3 rounded-lg text-xs font-medium cursor-pointer border transition-colors ${
                    packingPrintConfig.mode === 'LISTA_COMPLETA'
                      ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900'
                      : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                  }`}
                >
                  Lista de empaque completa (Carta / A4)
                </button>
              </div>

              <div className="p-4 overflow-y-auto space-y-4">
                {/* 1. Selector de Tipo de Hoja / Etiqueta */}
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-200 mb-1.5">
                    1. Tipo de papel o etiqueta (impresora térmica o láser)
                  </label>
                  <select
                    value={packingPrintConfig.presetId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      const found = LABEL_PAGE_PRESETS.find((p) => p.id === nextId);
                      setPackingPrintConfig((prev) => ({
                        ...prev,
                        presetId: nextId,
                        orientation: found?.defaultOrientation || prev.orientation,
                        marginMm: found?.category === 'termica' ? 1.5 : 8
                      }));
                    }}
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white text-xs font-medium outline-none cursor-pointer"
                  >
                    <optgroup label="Etiquetas pequeñas (impresora térmica Zebra / TSC)">
                      {LABEL_PAGE_PRESETS.filter((p) => p.category === 'termica').map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Hojas estándar (impresora láser / tinta)">
                      {LABEL_PAGE_PRESETS.filter((p) => p.category === 'hoja').map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Medida personalizada">
                      {LABEL_PAGE_PRESETS.filter((p) => p.category === 'custom').map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </optgroup>
                  </select>

                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {[
                      { id: '100x80', tag: 'Térmica 100×80 mm', orient: 'landscape', m: 1.5 },
                      { id: '100x50', tag: 'Térmica 100×50 mm', orient: 'landscape', m: 1.5 },
                      { id: '80x50', tag: 'Térmica 80×50 mm', orient: 'landscape', m: 1.5 },
                      { id: 'letter', tag: 'Hoja Carta', orient: 'portrait', m: 8 },
                      { id: 'half_letter', tag: 'Media Carta', orient: 'landscape', m: 6 },
                      { id: 'a4', tag: 'Hoja A4', orient: 'portrait', m: 8 }
                    ].map((q) => (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() =>
                          setPackingPrintConfig((prev) => ({
                            ...prev,
                            presetId: q.id,
                            orientation: q.orient,
                            marginMm: q.m
                          }))
                        }
                        className={`h-7 px-2.5 rounded-md text-[11px] font-medium border cursor-pointer ${
                          packingPrintConfig.presetId === q.id
                            ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900'
                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {q.tag}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 2. Orientación y Escala */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-200 mb-1">
                      2. Orientación de hoja
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setPackingPrintConfig((prev) => ({ ...prev, orientation: 'landscape' }))
                        }
                        className={`h-8 px-3 rounded-lg text-xs font-medium border cursor-pointer ${
                          packingPrintConfig.orientation === 'landscape'
                            ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900'
                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                        }`}
                      >
                        Horizontal
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setPackingPrintConfig((prev) => ({ ...prev, orientation: 'portrait' }))
                        }
                        className={`h-8 px-3 rounded-lg text-xs font-medium border cursor-pointer ${
                          packingPrintConfig.orientation === 'portrait'
                            ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900'
                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                        }`}
                      >
                        Vertical
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-200 mb-1 tabular-nums">
                      3. Escala de impresión ({packingPrintConfig.scalePct}%)
                    </label>
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="range"
                        min={65}
                        max={145}
                        step={5}
                        value={packingPrintConfig.scalePct}
                        onChange={(e) =>
                          setPackingPrintConfig((prev) => ({
                            ...prev,
                            scalePct: Number(e.target.value)
                          }))
                        }
                        className="flex-1 accent-[#1E293B] cursor-pointer"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setPackingPrintConfig((prev) => ({ ...prev, scalePct: 100 }))
                        }
                        className="h-7 px-2.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer tabular-nums"
                      >
                        100%
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900/60 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setPackingPrintConfig((prev) => ({ ...prev, isOpen: false }))}
                  className="h-8 px-3.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 cursor-pointer hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={executePackingPrint}
                  className="h-9 px-4 rounded-lg text-xs font-medium bg-[#1E293B] hover:bg-[#0F172A] text-white flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Printer size={15} /> Abrir vista de impresión
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
};

export default PackingListsModal;

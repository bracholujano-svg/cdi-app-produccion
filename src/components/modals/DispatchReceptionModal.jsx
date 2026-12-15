import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import {
  Truck,
  X,
  Search,
  Package,
  QrCode,
  Camera,
  CheckCircle2,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  History,
  Printer,
  FileSpreadsheet,
  FileText,
  UserCheck,
  AlertTriangle,
  ShieldCheck
} from 'lucide-react';
import { useAppContext } from '../../context/AppContext';
import CDILogo from '../ui/CDILogo';
import { WindowControls, MinimizedWindowDock } from '../ui/WindowControls';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { matchesFlexibleSearch } from '../../utils/searchFilter';
import { SUPERVISORES } from '../../utils/constants';
import { sanitizePlantText, validatePlantSubmissionText } from '../../utils/inputSecurity';
import { printDispatchLabelsOrSheet } from '../../utils/colorQrHelper';
import {
  buildDispatchPackagesDataset,
  findPackageByScannedQr,
  playDispatchBeep,
  syncDispatchPackagesAuditToSupabase,
  exportDispatchAuditToExcel,
  exportDispatchAuditToPdf,
  formatAuditDateTime
} from '../../utils/dispatchAuditHelper';

const QUICK_RECEPTION_NOTES = [
  'Embalaje intacto',
  'Caja golpeada',
  'Falta rótulo',
  'Recibido conforme en muelle'
];

const formatReadablePkgCode = (code = '') => {
  const raw = String(code || '').trim();
  if (!raw) return 'Paquete';
  return raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
};

const DispatchReceptionModal = () => {
  const {
    supervisorProfile,
    orders,
    setOrders,
    packingLists,
    setPackingLists,
    syncOrdersBatchToSupabase,
    syncOrderToSupabase,
    syncPackingListsBatchToSupabase,
    setShowDispatchReceptionModal,
    openDispatchModal,
    scannedQrTarget,
    setScannedQrTarget
  } = useAppContext();

  // Ventana multitarea
  const [isMaximized, setIsMaximized] = useState(true);
  const [isMinimized, setIsMinimized] = useState(false);

  // Navegación unificada por etapas y filtros de mesa
  const [activeStageTab, setActiveStageTab] = useState('ETAPA_1'); // 'ETAPA_1' | 'ETAPA_2' | 'ETAPA_3'
  const [isOrdersBandExpanded, setIsOrdersBandExpanded] = useState(true);
  const [selectedPedidoFilter, setSelectedPedidoFilter] = useState('TODOS');

  // Buscador global y filtros
  const [globalSearch, setGlobalSearch] = useState('');
  const debouncedSearch = useDebouncedValue(globalSearch, 200);

  // Campos de auditoría de recepción en Despachos
  const [receiverName, setReceiverName] = useState(
    () => supervisorProfile?.name || 'DESPACHOS'
  );
  const [receptionNoteGlobal, setReceptionNoteGlobal] = useState('');
  const [customNoteMode, setCustomNoteMode] = useState(false);
  const [perPkgNotes, setPerPkgNotes] = useState({});
  const [expandedNoteKeys, setExpandedNoteKeys] = useState(() => new Set());
  const [selectedBultoKeys, setSelectedBultoKeys] = useState(() => new Set());
  const [isSubmittingReception, setIsSubmittingReception] = useState(false);

  // Escáner QR (Pistola USB y Cámara Web dinámica)
  const [qrScanInput, setQrScanInput] = useState('');
  const [scanFeedback, setScanFeedback] = useState(null); // { type: 'ok'|'warn'|'error', text: string }
  const [focusedScannedBultoKey, setFocusedScannedBultoKey] = useState(null);
  const [showCameraScanner, setShowCameraScanner] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const html5QrRef = useRef(null);
  const qrInputRef = useRef(null);

  // Filtros exclusivos del Historial auditado
  const [historyDateFrom, setHistoryDateFrom] = useState('');
  const [historyDateTo, setHistoryDateTo] = useState('');
  const [historyClientFilter, setHistoryClientFilter] = useState('TODOS');
  const [historyResponsibleFilter, setHistoryResponsibleFilter] = useState('TODOS');
  const [historyStatusFilter, setHistoryStatusFilter] = useState('TODOS'); // 'TODOS' | 'RECIBIDO_DESPACHOS' | 'DESPACHADO'
  const [historyOriginFilter, setHistoryOriginFilter] = useState('TODOS'); // 'TODOS' | 'BULTO_QR' | 'HISTORICO_PEDIDO'
  const [visibleRowsLimit, setVisibleRowsLimit] = useState(40);
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    if (supervisorProfile?.name) {
      setReceiverName((prev) => prev || supervisorProfile.name);
    }
  }, [supervisorProfile?.name]);

  // Dataset unificado de bultos entregados por Empaque
  const dataset = useMemo(
    () => buildDispatchPackagesDataset(packingLists, orders),
    [packingLists, orders]
  );

  // Detener cámara si se cierra o minimiza el lector
  const stopCameraScanner = useCallback(async () => {
    if (html5QrRef.current) {
      try {
        if (html5QrRef.current.isScanning) {
          await html5QrRef.current.stop();
        }
        await html5QrRef.current.clear();
      } catch (_) {}
      html5QrRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!showCameraScanner) {
      stopCameraScanner();
      return;
    }
    let cancelled = false;
    setCameraError('');

    const startCam = async () => {
      try {
        const { Html5Qrcode } = await import('html5-qrcode');
        if (cancelled) return;
        const container = document.getElementById('cdi-dispatch-qr-reader');
        if (!container) return;
        const scanner = new Html5Qrcode('cdi-dispatch-qr-reader');
        html5QrRef.current = scanner;
        await scanner.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 210, height: 210 } },
          (decoded) => {
            if (!cancelled) {
              handleQrScannedText(decoded, 'QR_CAMARA');
            }
          },
          () => {}
        );
      } catch (err) {
        if (!cancelled) {
          setCameraError(
            'No se pudo iniciar la cámara web. Puedes usar la pistola USB o pegar el código del bulto.'
          );
        }
      }
    };

    const timer = setTimeout(startCam, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      stopCameraScanner();
    };
  }, [showCameraScanner]);

  useEffect(() => {
    return () => {
      stopCameraScanner();
    };
  }, [stopCameraScanner]);

  // Confirmar recepción auditada de 1 o múltiples bultos
  const confirmPackagesReception = useCallback(
    async (packagesToReceive = [], metodo = 'MANUAL_CHECK') => {
      const candidates = Array.isArray(packagesToReceive)
        ? packagesToReceive
        : [packagesToReceive];
      const validPending = [];
      const alreadyProcessed = [];

      candidates.forEach((p) => {
        if (!p) return;
        if (p.estadoEfectivo !== 'PENDIENTE_RECEPCION' || p.recibidoAt) {
          alreadyProcessed.push(p);
        } else {
          validPending.push(p);
        }
      });

      if (validPending.length === 0) {
        if (alreadyProcessed.length > 0) {
          const first = alreadyProcessed[0];
          playDispatchBeep('warn');
          setScanFeedback({
            type: 'warn',
            text: `Bulto ${first.codigoPaquete} (#${first.pedidoNum}) ya fue recibido por ${first.recibidoPorNombre || 'Despachos'} el ${formatAuditDateTime(first.recibidoAt)}. No se permite re-chuleo duplicado.`
          });
        }
        return false;
      }

      const receiverCheck = validatePlantSubmissionText(
        receiverName || supervisorProfile?.name || 'DESPACHOS',
        {
          fieldLabel: 'Quién recibe en Despachos',
          maxLength: 80,
          allowNewlines: false,
          uppercase: true,
          required: true
        }
      );
      if (!receiverCheck.valid) {
        setScanFeedback({ type: 'error', text: receiverCheck.error });
        return false;
      }

      const globalObsCheck = validatePlantSubmissionText(receptionNoteGlobal || '', {
        fieldLabel: 'Observación de recepción',
        maxLength: 400,
        allowNewlines: false
      });
      if (!globalObsCheck.valid) {
        setScanFeedback({ type: 'error', text: globalObsCheck.error });
        return false;
      }

      setIsSubmittingReception(true);
      const nowIso = new Date().toISOString();
      const authenticatedEmail = sanitizePlantText(supervisorProfile?.email || '', {
        maxLength: 140,
        allowNewlines: false
      });
      const authenticatedUid = supervisorProfile?.id || null;
      const receiverDisplay = receiverCheck.value;

      try {
        const byListId = new Map();
        const orderAuditUpdates = new Map(); // orderId -> { bultosCodes: [], obsList: [] }
        const auditRowsToSync = [];

        validPending.forEach((rec) => {
          const perNoteRaw = perPkgNotes[rec.bultoKey] ?? '';
          const perNoteClean = sanitizePlantText(perNoteRaw || globalObsCheck.value || '', {
            maxLength: 400,
            allowNewlines: false
          });

          if (!byListId.has(rec.packingListId)) {
            byListId.set(rec.packingListId, new Map());
          }
          byListId.get(rec.packingListId).set(rec.pkgId, {
            estado_bulto: 'RECIBIDO_DESPACHOS',
            recibido_despachos_at: nowIso,
            recibido_despachos_por_nombre: receiverDisplay,
            recibido_despachos_por: receiverDisplay,
            recibido_despachos_por_email: authenticatedEmail,
            recibido_despachos_por_uid: authenticatedUid,
            recibido_despachos_obs: perNoteClean,
            recibido_despachos_metodo: metodo
          });

          auditRowsToSync.push({
            ...rec,
            estadoEfectivo: 'RECIBIDO_DESPACHOS',
            recibidoAt: nowIso,
            recibidoPorNombre: receiverDisplay,
            recibidoPorEmail: authenticatedEmail,
            recibidoPorUid: authenticatedUid,
            recibidoObs: perNoteClean,
            recibidoMetodo: metodo
          });

          (rec.linkedOrders || []).forEach((ord) => {
            if (!ord?.id) return;
            if (!orderAuditUpdates.has(ord.id)) {
              orderAuditUpdates.set(ord.id, {
                bultosCodes: [],
                obsList: []
              });
            }
            const entry = orderAuditUpdates.get(ord.id);
            entry.bultosCodes.push(`${rec.codigoPaquete} (${rec.codigoUnicoPedido})`);
            if (perNoteClean) entry.obsList.push(`${rec.codigoPaquete}: ${perNoteClean}`);
          });
        });

        // 1. Actualizar PackingLists en memoria y Supabase
        const updatedListsBatch = [];
        const nextPackingLists = (packingLists || []).map((list) => {
          const listKey = list?.id;
          const pkgPatchMap = byListId.get(listKey);
          if (!pkgPatchMap) return list;

          const updatedPkgs = (list.packages || []).map((pkg, idx) => {
            const pid = String(pkg?.id || `${list.pedidoNum}_B${String(pkg?.consecutivo || idx + 1).padStart(2, '0')}`);
            const patch = pkgPatchMap.get(pid);
            if (!patch) return pkg;
            // Bloqueo adicional de idempotencia ante condición de carrera
            if (pkg.recibido_despachos_at) return pkg;
            return {
              ...pkg,
              ...patch
            };
          });

          const updatedList = {
            ...list,
            actualizadoEn: nowIso,
            packages: updatedPkgs
          };
          updatedListsBatch.push(updatedList);
          return updatedList;
        });

        setPackingLists(nextPackingLists);
        if (updatedListsBatch.length > 0 && syncPackingListsBatchToSupabase) {
          await syncPackingListsBatchToSupabase(updatedListsBatch);
        }

        // 2. Actualizar órdenes asociadas en `orders` (`historial` + `recepcionDespachos` + `packingListSnapshot`)
        const updatedListsByPedido = new Map(
          updatedListsBatch.map((l) => [String(l.pedidoNum || '').trim().toUpperCase(), l])
        );
        const ordersToSync = [];

        const nextOrders = (orders || []).map((ord) => {
          if (!ord?.id) return ord;
          const pedKey = String(ord.pedidoNum || '').trim().toUpperCase();
          const listMatch = updatedListsByPedido.get(pedKey);
          const itemAudit = orderAuditUpdates.get(ord.id);
          if (!itemAudit && !listMatch) return ord;

          const prevRec = ord.recepcionDespachos && typeof ord.recepcionDespachos === 'object'
            ? ord.recepcionDespachos
            : {};
          const prevBultos = Array.isArray(prevRec.bultosRecibidos) ? prevRec.bultosRecibidos : [];
          const mergedBultos = itemAudit
            ? Array.from(new Set([...prevBultos, ...itemAudit.bultosCodes]))
            : prevBultos;

          const nextHistory = itemAudit
            ? [
                ...(Array.isArray(ord.historial) ? ord.historial : []),
                {
                  fecha: nowIso,
                  supervisor: supervisorProfile?.name || receiverDisplay,
                  accion: `Recepción Auditada en Despachos (${itemAudit.bultosCodes.join(', ')})`,
                  entrega: 'EMPAQUE',
                  recibe: receiverDisplay,
                  nota: itemAudit.obsList.join(' | ') || globalObsCheck.value || 'Bulto recibido conforme en Despachos'
                }
              ]
            : ord.historial;

          const updatedOrd = {
            ...ord,
            recepcionDespachos: itemAudit
              ? {
                  ...prevRec,
                  ultimoRecibidoAt: nowIso,
                  recibidoPorNombre: receiverDisplay,
                  recibidoPorEmail: authenticatedEmail,
                  recibidoPorUid: authenticatedUid,
                  observacion: itemAudit.obsList.join(' | ') || globalObsCheck.value || '',
                  bultosRecibidos: mergedBultos
                }
              : ord.recepcionDespachos,
            packingListSnapshot: listMatch || ord.packingListSnapshot || null,
            historial: nextHistory
          };

          ordersToSync.push(updatedOrd);
          return updatedOrd;
        });

        if (ordersToSync.length > 0) {
          setOrders(nextOrders);
          if (syncOrdersBatchToSupabase) {
            await syncOrdersBatchToSupabase(ordersToSync, { silentAlerts: true });
          } else if (syncOrderToSupabase) {
            for (const oSync of ordersToSync) {
              await syncOrderToSupabase(oSync);
            }
          }
        }

        // 3. Sincronización auditada en tabla `despachos_logistica` (respeta candado de sesión)
        await syncDispatchPackagesAuditToSupabase(auditRowsToSync, Boolean(supervisorProfile));

        // Limpiar selección y foco de recibidos
        setSelectedBultoKeys((prev) => {
          const next = new Set(prev);
          validPending.forEach((p) => next.delete(p.bultoKey));
          return next;
        });
        setFocusedScannedBultoKey((prev) =>
          prev && validPending.some((p) => p.bultoKey === prev) ? null : prev
        );
        setPerPkgNotes((prev) => {
          const next = { ...prev };
          validPending.forEach((p) => delete next[p.bultoKey]);
          return next;
        });
        setExpandedNoteKeys((prev) => {
          if (prev.size === 0) return prev;
          const next = new Set(prev);
          validPending.forEach((p) => next.delete(p.bultoKey));
          return next;
        });

        playDispatchBeep('ok');
        const msg =
          validPending.length === 1
            ? `Recibido ${validPending[0].codigoPaquete} (#${validPending[0].pedidoNum}) por ${receiverDisplay}.`
            : `Confirmada recepción de ${validPending.length} bultos por ${receiverDisplay}.`;
        setScanFeedback({ type: 'ok', text: msg });
        return true;
      } catch (err) {
        console.error('Error confirmando recepción en Despachos:', err);
        setScanFeedback({
          type: 'error',
          text: 'No se pudo completar la recepción del bulto. Intenta nuevamente.'
        });
        return false;
      } finally {
        setIsSubmittingReception(false);
      }
    },
    [
      receiverName,
      receptionNoteGlobal,
      perPkgNotes,
      supervisorProfile,
      packingLists,
      orders,
      setPackingLists,
      setOrders,
      syncPackingListsBatchToSupabase,
      syncOrdersBatchToSupabase,
      syncOrderToSupabase
    ]
  );

  // Procesar lectura de QR por pistola USB o cámara
  const handleQrScannedText = useCallback(
    async (rawText, source = 'QR_PISTOLA') => {
      const clean = String(rawText || '').trim();
      if (!clean) return;

      const matched = findPackageByScannedQr(clean, dataset.allDeliveredPackages);
      if (!matched) {
        playDispatchBeep('warn');
        setScanFeedback({
          type: 'error',
          text: `No se encontró un bulto entregado por Empaque para el código escaneado ("${clean.slice(0, 60)}").`
        });
        return;
      }

      setSelectedPedidoFilter(matched.pedidoNum);

      if (matched.estadoEfectivo !== 'PENDIENTE_RECEPCION') {
        playDispatchBeep('warn');
        setScanFeedback({
          type: 'warn',
          text:
            matched.estadoEfectivo === 'DESPACHADO'
              ? `El bulto ${matched.codigoPaquete} (#${matched.pedidoNum}) ya fue despachado al cliente el ${formatAuditDateTime(matched.despachadoAt)}.`
              : `Bulto ${matched.codigoPaquete} (#${matched.pedidoNum}) ya fue recibido por ${matched.recibidoPorNombre || 'Despachos'} (${formatAuditDateTime(matched.recibidoAt)}). Re-chuleo bloqueado.`
        });
        setQrScanInput('');
        return;
      }

      const ok = await confirmPackagesReception([matched], source);
      if (ok) {
        setQrScanInput('');
      }
    },
    [dataset.allDeliveredPackages, confirmPackagesReception]
  );

  // Procesar llegada desde escáner global (pistola USB, buscador principal, QRScannerModal o botón Escanear QR Paquete)
  const handleExternalQrTarget = useCallback(
    async (qrTarget) => {
      if (!qrTarget) return;
      setIsMinimized(false);
      setActiveStageTab('ETAPA_1');

      if (qrTarget.autoStartCamera) {
        setShowCameraScanner(true);
        setScanFeedback({
          type: 'ok',
          text: 'Cámara QR lista: apunta al código del paquete/bulto de Empaque para recibirlo.'
        });
        return;
      }

      const lookupString =
        qrTarget.raw ||
        (qrTarget.pedidoNum
          ? `${qrTarget.pedidoNum}-B${String(qrTarget.bultoNum || 1).padStart(2, '0')}`
          : qrTarget.codigoPaquete || '');

      const matched = lookupString
        ? findPackageByScannedQr(lookupString, dataset.allDeliveredPackages)
        : null;

      if (!matched) {
        if (qrTarget.pedidoNum) {
          setSelectedPedidoFilter(String(qrTarget.pedidoNum).trim().toUpperCase());
        }
        setFocusedScannedBultoKey(null);
        playDispatchBeep('warn');
        setScanFeedback({
          type: 'warn',
          text: qrTarget.pedidoNum
            ? `Se detectó el código de paquete para Pedido #${qrTarget.pedidoNum}, pero aún no aparece entregado desde Empaque en la Mesa de Recepción.`
            : 'No se encontró un bulto entregado por Empaque para el QR escaneado.'
        });
        return;
      }

      setSelectedPedidoFilter(matched.pedidoNum);

      if (matched.estadoEfectivo !== 'PENDIENTE_RECEPCION') {
        setFocusedScannedBultoKey(null);
        playDispatchBeep('warn');
        setScanFeedback({
          type: 'warn',
          text:
            matched.estadoEfectivo === 'DESPACHADO'
              ? `El bulto ${matched.codigoPaquete} (#${matched.pedidoNum}) ya fue despachado al cliente el ${formatAuditDateTime(matched.despachadoAt)}.`
              : `El bulto ${matched.codigoPaquete} (#${matched.pedidoNum}) ya fue recibido por ${matched.recibidoPorNombre || 'Despachos'} (${formatAuditDateTime(matched.recibidoAt)}). Re-chuleo bloqueado.`
        });
        return;
      }

      // Segundo escaneo sobre el mismo bulto enfocado -> confirmación directa al instante
      if (focusedScannedBultoKey && focusedScannedBultoKey === matched.bultoKey) {
        await confirmPackagesReception([matched], 'QR_DOBLE_CONFIRMACION');
        return;
      }

      // Primer escaneo externo -> enfocar y resaltar bulto listo para confirmar con 1 clic o 2° escaneo
      setFocusedScannedBultoKey(matched.bultoKey);
      setSelectedBultoKeys((prev) => new Set([...prev, matched.bultoKey]));
      playDispatchBeep('ok');
      setScanFeedback({
        type: 'ok',
        text: `Paquete ${matched.codigoPaquete} (#${matched.pedidoNum}) ubicado y listo. Confirma su recepción o vuelve a escanearlo para aprobar.`
      });
    },
    [dataset.allDeliveredPackages, focusedScannedBultoKey, confirmPackagesReception]
  );

  // Si llegó desde el lector QR global de la app (?qr=EMPAQUE / DESPACHO / GLOBAL_SCAN)
  useEffect(() => {
    if (!scannedQrTarget) return;
    handleExternalQrTarget(scannedQrTarget);
    setScannedQrTarget(null);
  }, [scannedQrTarget, handleExternalQrTarget, setScannedQrTarget]);

  // Escuchar escaneos globales en vivo cuando el modal ya está abierto
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onGlobalBultoQr = (evt) => {
      if (evt?.detail) {
        handleExternalQrTarget({ ...evt.detail, triggerSource: 'GLOBAL_SCAN' });
      }
    };
    window.addEventListener('cdi-global-bulto-qr', onGlobalBultoQr);
    return () => window.removeEventListener('cdi-global-bulto-qr', onGlobalBultoQr);
  }, [handleExternalQrTarget]);

  // Filtrado transversal con `matchesFlexibleSearch`
  const matchesPackageSearch = useCallback(
    (pkg) => {
      if (selectedPedidoFilter !== 'TODOS' && pkg.pedidoNum !== selectedPedidoFilter) {
        return false;
      }
      if (!debouncedSearch.trim()) return true;
      const log = pkg.datosLogistica || {};
      return matchesFlexibleSearch(debouncedSearch, [
        pkg.pedidoNum,
        pkg.cliente,
        pkg.numeroEmpaque,
        pkg.codigoRemision,
        pkg.codigoPaquete,
        pkg.codigoUnicoPedido,
        pkg.tipoEmpaque,
        pkg.productosResumen,
        pkg.empacadoPor,
        pkg.entregadoPor,
        pkg.recibidoPorNombre,
        pkg.despachadoPor,
        log.nombreChofer,
        log.placaMarca,
        log.empresaTransporte
      ]);
    },
    [selectedPedidoFilter, debouncedSearch]
  );

  const filteredPending = useMemo(() => {
    const list = dataset.pendingPackages.filter(matchesPackageSearch);
    if (!focusedScannedBultoKey) return list;
    return [...list].sort((a, b) => {
      if (a.bultoKey === focusedScannedBultoKey) return -1;
      if (b.bultoKey === focusedScannedBultoKey) return 1;
      return 0;
    });
  }, [dataset.pendingPackages, matchesPackageSearch, focusedScannedBultoKey]);

  const focusedPendingPkg = useMemo(
    () =>
      focusedScannedBultoKey
        ? dataset.pendingPackages.find((p) => p.bultoKey === focusedScannedBultoKey) || null
        : null,
    [dataset.pendingPackages, focusedScannedBultoKey]
  );

  const filteredReadyForOutput = useMemo(
    () => dataset.receivedReadyPackages.filter(matchesPackageSearch),
    [dataset.receivedReadyPackages, matchesPackageSearch]
  );

  // Listas auxiliares para filtros de Historial auditado unificado (354 históricos + bultos QR)
  const historyFilterOptions = useMemo(() => {
    const clients = new Set();
    const responsibles = new Set();
    dataset.unifiedHistoryRows.forEach((p) => {
      if (p.cliente) clients.add(p.cliente);
      if (p.entregadoPor) responsibles.add(p.entregadoPor);
      if (p.recibidoPorNombre) responsibles.add(p.recibidoPorNombre);
      if (p.despachadoPor) responsibles.add(p.despachadoPor);
    });
    return {
      clients: Array.from(clients).sort(),
      responsibles: Array.from(responsibles).sort()
    };
  }, [dataset.unifiedHistoryRows]);

  const filteredHistoryRows = useMemo(() => {
    const fromMs = historyDateFrom ? new Date(`${historyDateFrom}T00:00:00`).getTime() : null;
    const toMs = historyDateTo ? new Date(`${historyDateTo}T23:59:59`).getTime() : null;

    return dataset.unifiedHistoryRows
      .filter((p) => {
        if (!matchesPackageSearch(p)) return false;

        if (historyOriginFilter !== 'TODOS' && p.origenRegistro !== historyOriginFilter) {
          return false;
        }
        if (historyStatusFilter !== 'TODOS' && p.estadoEfectivo !== historyStatusFilter) {
          return false;
        }
        if (historyClientFilter !== 'TODOS' && p.cliente !== historyClientFilter) {
          return false;
        }
        if (historyResponsibleFilter !== 'TODOS') {
          const matchesResp =
            p.entregadoPor === historyResponsibleFilter ||
            p.empacadoPor === historyResponsibleFilter ||
            p.recibidoPorNombre === historyResponsibleFilter ||
            p.despachadoPor === historyResponsibleFilter;
          if (!matchesResp) return false;
        }

        if (fromMs || toMs) {
          const refIso = p.despachadoAt || p.recibidoAt || p.entregadoAt || p.empacadoAt;
          const refMs = refIso ? new Date(refIso).getTime() : 0;
          if (fromMs && (!refMs || refMs < fromMs)) return false;
          if (toMs && (!refMs || refMs > toMs)) return false;
        }

        return true;
      })
      .sort((a, b) => {
        const ta = Math.max(
          new Date(a.despachadoAt || 0).getTime() || 0,
          new Date(a.recibidoAt || 0).getTime() || 0,
          new Date(a.entregadoAt || 0).getTime() || 0
        );
        const tb = Math.max(
          new Date(b.despachadoAt || 0).getTime() || 0,
          new Date(b.recibidoAt || 0).getTime() || 0,
          new Date(b.entregadoAt || 0).getTime() || 0
        );
        return tb - ta;
      });
  }, [
    dataset.unifiedHistoryRows,
    matchesPackageSearch,
    historyOriginFilter,
    historyStatusFilter,
    historyClientFilter,
    historyResponsibleFilter,
    historyDateFrom,
    historyDateTo
  ]);

  // Agrupación por pedido para Etapa 2 (listos para salida)
  const readyByPedidoGroups = useMemo(() => {
    const map = new Map();
    filteredReadyForOutput.forEach((pkg) => {
      if (!map.has(pkg.pedidoNum)) {
        map.set(pkg.pedidoNum, {
          pedidoNum: pkg.pedidoNum,
          cliente: pkg.cliente,
          numeroEmpaque: pkg.numeroEmpaque,
          codigoRemision: pkg.codigoRemision,
          packages: [],
          ordersMap: new Map()
        });
      }
      const g = map.get(pkg.pedidoNum);
      g.packages.push(pkg);
      (pkg.linkedOrders || []).forEach((o) => {
        if (o && o.id && o.estadoInterno !== 'DESPACHADO') {
          g.ordersMap.set(o.id, o);
        }
      });
    });
    return Array.from(map.values()).map((g) => ({
      ...g,
      dispatchableOrders: Array.from(g.ordersMap.values())
    }));
  }, [filteredReadyForOutput]);

  const toggleSelectBulto = (bultoKey) => {
    setSelectedBultoKeys((prev) => {
      const next = new Set(prev);
      if (next.has(bultoKey)) next.delete(bultoKey);
      else next.add(bultoKey);
      return next;
    });
  };

  const toggleExpandNote = (bultoKey) => {
    setExpandedNoteKeys((prev) => {
      const next = new Set(prev);
      if (next.has(bultoKey)) next.delete(bultoKey);
      else next.add(bultoKey);
      return next;
    });
  };

  const allVisibleSelected =
    filteredPending.length > 0 &&
    filteredPending.every((p) => selectedBultoKeys.has(p.bultoKey));

  const toggleSelectAllVisible = () => {
    setSelectedBultoKeys((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        filteredPending.forEach((p) => next.delete(p.bultoKey));
      } else {
        filteredPending.forEach((p) => next.add(p.bultoKey));
      }
      return next;
    });
  };

  const selectedPendingObjects = useMemo(
    () => dataset.pendingPackages.filter((p) => selectedBultoKeys.has(p.bultoKey)),
    [dataset.pendingPackages, selectedBultoKeys]
  );

  const handleExport = async (type) => {
    if (filteredHistoryRows.length === 0 || isExporting) return;
    setIsExporting(true);
    try {
      if (type === 'EXCEL') {
        await exportDispatchAuditToExcel(filteredHistoryRows, 'Historial_Recepcion_Despachos_CDI');
      } else {
        await exportDispatchAuditToPdf(
          filteredHistoryRows,
          `Registros: ${filteredHistoryRows.length}${selectedPedidoFilter !== 'TODOS' ? ` · Pedido #${selectedPedidoFilter}` : ''}`
        );
      }
    } catch (err) {
      console.error('Error exportando auditoría de despachos:', err);
      alert('No se pudo generar el archivo de exportación.');
    } finally {
      setIsExporting(false);
    }
  };

  const handlePrintPkgDispatchLabel = (pkg) => {
    if (!pkg) return;
    const log = pkg.datosLogistica || {};
    printDispatchLabelsOrSheet(
      {
        order_no: pkg.pedidoNum,
        client_name: pkg.cliente || 'CLIENTE CDI',
        project_name: pkg.proyecto || 'DESPACHO PLANTA',
        remision: pkg.codigoRemision || 'REM-0001',
        numero_empaque: pkg.numeroEmpaque || 'EMP-0001',
        carrier: log.empresaTransporte || log.tipoTransporte || 'Transporte CDI',
        plate: log.placaMarca || 'S/P',
        driver_name: log.nombreChofer || pkg.recibidoPorNombre || 'Muelle Despachos',
        destination: pkg.cliente || 'CLIENTE CDI',
        receiver_name: pkg.recibidoPorNombre || pkg.cliente,
        observations: pkg.recibidoObs || pkg.observacionesEmpaque || '',
        dispatched_at: pkg.despachadoAt || pkg.recibidoAt || Date.now(),
        items: (pkg.items || []).map((it) => ({
          order_no: pkg.pedidoNum,
          item_code: it.codArticulo || 'S/C',
          part_description: it.nombre || 'BULTO EMPACADO',
          quantity: Number(
            it.cantidadMostradaBulto ?? it.cantidadEnEsteBulto ?? it.cantidadEmpacada ?? 1
          ),
          area: pkg.estadoEfectivo === 'DESPACHADO' ? 'DESPACHADO' : 'DESPACHOS'
        }))
      },
      {
        dispatchMode: 'ETIQUETAS_DESPACHO',
        presetId: '100x80',
        orientation: 'landscape',
        scalePct: 100
      }
    );
  };

  if (isMinimized) {
    return (
      <MinimizedWindowDock
        isMinimized={true}
        title="Despachos y Recepción"
        subtitle={`${dataset.kpis.pendingCount} pendientes · ${dataset.kpis.receivedReadyCount} en muelle`}
        icon={Truck}
        accentClass="bg-[#1E293B] text-[#D4AF37]"
        onRestore={() => setIsMinimized(false)}
        onClose={() => setShowDispatchReceptionModal(false)}
      />
    );
  }

  return (
    <div
      className={`fixed inset-0 bg-slate-900/75 z-[100] flex items-center justify-center overflow-hidden ${
        isMaximized ? 'p-0' : 'p-2 md:p-5'
      }`}
    >
      <div
        className={`bg-[#F4F5F7] dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden ${
          isMaximized
            ? 'w-screen h-screen rounded-none'
            : 'w-[92vw] h-[88vh] rounded-2xl shadow-xl'
        }`}
      >
        {/* 1. CABECERA SUPERIOR ÚNICA Y COMPACTA */}
        <div className="bg-white dark:bg-[#111827] border-b border-slate-200 dark:border-slate-800 px-3.5 py-2 flex items-center justify-between gap-2 flex-wrap shrink-0">
          <div className="flex items-center gap-2 flex-wrap min-w-0 flex-1">
            <div className="flex items-center gap-2 min-w-0">
              <CDILogo heightClass="h-6 w-auto" />
              <div className="h-4 w-px bg-slate-200 dark:bg-slate-700 hidden sm:block shrink-0" />
              <h2 className="text-sm font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
                Despachos y Recepción de Bultos
              </h2>
            </div>

            {/* Buscador global con matchesFlexibleSearch */}
            <div className="flex items-center h-8 bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 focus-within:border-[#2E435B] focus-within:ring-2 focus-within:ring-[#D4AF37]/25 transition-colors">
              <Search size={13} className="text-slate-400 mr-1.5 shrink-0" />
              <input
                type="text"
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder="Pedido, EMP, REM, bulto, cliente o producto..."
                className="bg-transparent text-xs font-medium text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none w-44 sm:w-60"
              />
              {globalSearch && (
                <button
                  type="button"
                  onClick={() => setGlobalSearch('')}
                  className="text-slate-400 hover:text-rose-500 ml-1 cursor-pointer"
                  title="Limpiar búsqueda"
                >
                  <X size={13} />
                </button>
              )}
            </div>

            {/* Botón directo de cámara QR para tabletas/celulares de muelle */}
            <button
              type="button"
              onClick={() => {
                setActiveStageTab('ETAPA_1');
                setShowCameraScanner((prev) => !prev);
              }}
              className={`h-8 px-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
                showCameraScanner
                  ? 'bg-emerald-600 text-white'
                  : 'bg-[#1E293B] hover:bg-[#0F172A] text-white'
              }`}
              title="Activar cámara para escanear QR de paquete"
            >
              <QrCode size={14} />
              <span>Escanear QR Paquete</span>
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0 ml-auto">
            <button
              type="button"
              onClick={() => {
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('cdi-force-sync'));
                }
              }}
              title="Sincronizar cambios con planta"
              className="h-7 px-2 rounded-md text-xs font-medium flex items-center gap-1 bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] hover:bg-emerald-100 dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60 transition-colors cursor-pointer"
            >
              <RotateCcw size={12} />
              <span>En vivo</span>
            </button>

            <WindowControls
              isMaximized={isMaximized}
              onToggleMaximize={() => setIsMaximized((prev) => !prev)}
              onMinimize={() => setIsMinimized(true)}
              onClose={() => setShowDispatchReceptionModal(false)}
            />
          </div>
        </div>

        {/* 2. NAVEGACIÓN UNIFICADA + BARRA DELGADA DE KPIs */}
        <div className="shrink-0 bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 px-3.5 py-1.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveStageTab('ETAPA_1')}
              className={`h-8 px-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-all cursor-pointer border tabular-nums ${
                activeStageTab === 'ETAPA_1'
                  ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300'
              }`}
            >
              <Package size={13} />
              <span>Por recibir ({filteredPending.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveStageTab('ETAPA_2')}
              className={`h-8 px-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-all cursor-pointer border tabular-nums ${
                activeStageTab === 'ETAPA_2'
                  ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300'
              }`}
            >
              <CheckCircle2 size={13} />
              <span>Recibidos ({filteredReadyForOutput.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveStageTab('ETAPA_3')}
              className={`h-8 px-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-all cursor-pointer border tabular-nums ${
                activeStageTab === 'ETAPA_3'
                  ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300'
              }`}
            >
              <History size={13} />
              <span>Historial ({filteredHistoryRows.length})</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 tabular-nums text-xs">
            <div className="py-1 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center gap-1.5">
              <span className="text-slate-500 dark:text-slate-400">Entregados:</span>
              <strong className="font-bold text-slate-900 dark:text-slate-100">
                {dataset.kpis.totalDelivered}
              </strong>
            </div>

            <button
              type="button"
              onClick={() => setActiveStageTab('ETAPA_1')}
              className="py-1 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-amber-300 flex items-center gap-1.5 cursor-pointer"
            >
              <span className="text-slate-500 dark:text-slate-400">Por recibir:</span>
              <strong className="font-bold text-amber-700 dark:text-amber-400">
                {dataset.kpis.pendingCount}
              </strong>
            </button>

            <button
              type="button"
              onClick={() => setActiveStageTab('ETAPA_2')}
              className="py-1 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-300 flex items-center gap-1.5 cursor-pointer"
            >
              <span className="text-slate-500 dark:text-slate-400">Recibidos:</span>
              <strong className="font-bold text-emerald-700 dark:text-emerald-400">
                {dataset.kpis.receivedReadyCount}
              </strong>
            </button>

            <button
              type="button"
              onClick={() => setActiveStageTab('ETAPA_3')}
              title={`${dataset.kpis.dispatchedCount} bultos QR · ${dataset.kpis.historicalDispatchedCount} históricos`}
              className="py-1 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-slate-400 flex items-center gap-1.5 cursor-pointer"
            >
              <span className="text-slate-500 dark:text-slate-400">Despachados:</span>
              <strong className="font-bold text-slate-900 dark:text-slate-100">
                {dataset.kpis.totalDispatchedUnifiedCount}
              </strong>
            </button>

            <div className="hidden xl:inline-flex items-center gap-1 pl-1 text-[11px] text-slate-500 dark:text-slate-400">
              <ShieldCheck size={13} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="truncate max-w-[140px]">{supervisorProfile?.name || 'Operador'}</span>
            </div>
          </div>
        </div>

        {/* 3. BANDA DELGADA Y COLAPSABLE DE PEDIDOS ENTREGADOS POR EMPAQUE */}
        <div className="bg-white/95 dark:bg-[#111827]/95 border-b border-slate-200 dark:border-slate-800 px-3.5 py-1.5 flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setIsOrdersBandExpanded((prev) => !prev)}
            className="h-7 px-2 rounded-md text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5 shrink-0 cursor-pointer tabular-nums"
            title="Mostrar u ocultar barra de pedidos entregados por Empaque"
          >
            <FolderOpen size={13} className="text-slate-500 shrink-0" />
            <span>Pedidos Empaque ({dataset.ordersChipsSummary.length})</span>
            {isOrdersBandExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>

          {isOrdersBandExpanded ? (
            <div className="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto custom-scrollbar">
              <button
                type="button"
                onClick={() => setSelectedPedidoFilter('TODOS')}
                className={`h-7 px-2.5 rounded-lg border text-xs font-medium transition-all flex items-center shrink-0 cursor-pointer ${
                  selectedPedidoFilter === 'TODOS'
                    ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900'
                    : 'bg-white dark:bg-slate-900/70 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:border-slate-300'
                }`}
              >
                Todos
              </button>

              {dataset.ordersChipsSummary.map((chip) => {
                const isSelected = selectedPedidoFilter === chip.pedidoNum;
                const receivedOrDispatched = chip.receivedCount + chip.dispatchedCount;
                return (
                  <button
                    key={chip.pedidoNum}
                    type="button"
                    onClick={() =>
                      setSelectedPedidoFilter(isSelected ? 'TODOS' : chip.pedidoNum)
                    }
                    title={`${chip.cliente} · ${receivedOrDispatched}/${chip.totalDelivered} recibidos`}
                    className={`h-7 px-2.5 rounded-lg border text-xs transition-all flex items-center gap-1.5 shrink-0 cursor-pointer tabular-nums ${
                      isSelected
                        ? 'bg-[#1E293B] text-white border-[#1E293B] dark:bg-slate-100 dark:text-slate-900'
                        : 'bg-white dark:bg-slate-900/70 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <span className="font-semibold">#{chip.pedidoNum}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[11px] font-medium ${
                        isSelected
                          ? 'bg-white/15 text-white dark:bg-slate-900/10 dark:text-slate-800'
                          : chip.pendingCount > 0
                          ? 'bg-[#FFFBEB] text-[#92400E] dark:bg-amber-950/60 dark:text-amber-300'
                          : 'bg-[#ECFDF5] text-[#065F46] dark:bg-emerald-950/60 dark:text-emerald-300'
                      }`}
                    >
                      {receivedOrDispatched}/{chip.totalDelivered}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            selectedPedidoFilter !== 'TODOS' && (
              <button
                type="button"
                onClick={() => setSelectedPedidoFilter('TODOS')}
                className="h-7 px-2.5 rounded-lg bg-[#1E293B] text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <span>Filtro: #{selectedPedidoFilter}</span>
                <X size={12} />
              </button>
            )
          )}
        </div>

        {/* CONTENEDOR OPERATIVO PRINCIPAL CON MÁXIMA ALTURA DISPONIBLE */}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {scanFeedback && (
            <div
              className={`mx-3.5 mt-2 px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center justify-between gap-2 shrink-0 ${
                scanFeedback.type === 'ok'
                  ? 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0] dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60'
                  : scanFeedback.type === 'warn'
                  ? 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A] dark:bg-amber-950/45 dark:text-amber-300 dark:border-amber-800/60'
                  : 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA] dark:bg-rose-950/45 dark:text-rose-300 dark:border-rose-800/60'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {scanFeedback.type === 'ok' ? (
                  <CheckCircle2 size={14} className="shrink-0" />
                ) : (
                  <AlertTriangle size={14} className="shrink-0" />
                )}
                <span className="truncate">{scanFeedback.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setScanFeedback(null)}
                className="p-0.5 rounded hover:bg-black/10 cursor-pointer shrink-0"
              >
                <X size={13} />
              </button>
            </div>
          )}

          {/* ======================================================================== */}
          {/* ETAPA 1: PENDIENTES POR RECIBIR DE EMPAQUE + CHULEO Y ESCÁNER QR        */}
          {/* ======================================================================== */}
          {activeStageTab === 'ETAPA_1' && (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              {/* SUB-BARRA COMPACTA DE ACCIÓN DE RECEPCIÓN EN UNA SOLA FILA */}
              <div className="shrink-0 bg-white dark:bg-[#111827] border-b border-slate-200 dark:border-slate-800 px-3.5 py-2 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer select-none shrink-0">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAllVisible}
                      disabled={filteredPending.length === 0}
                      className="w-3.5 h-3.5 rounded accent-[#1E293B] cursor-pointer"
                    />
                    <span className="tabular-nums">Todo ({filteredPending.length})</span>
                  </label>

                  <div className="flex items-center h-8 bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2 w-36 sm:w-44 shrink-0">
                    <UserCheck size={13} className="text-slate-400 mr-1.5 shrink-0" />
                    <input
                      type="text"
                      list="cdi-despachos-supervisores"
                      value={receiverName}
                      onChange={(e) => setReceiverName(e.target.value)}
                      placeholder="Recibe..."
                      aria-label="Quién recibe en Despachos"
                      className="bg-transparent text-xs font-medium text-slate-800 dark:text-slate-100 w-full focus:outline-none uppercase"
                    />
                    <datalist id="cdi-despachos-supervisores">
                      {supervisorProfile?.name && <option value={supervisorProfile.name} />}
                      {SUPERVISORES.map((s) => (
                        <option key={s} value={s} />
                      ))}
                    </datalist>
                  </div>

                  {/* Selector compacto unificado de novedad */}
                  <select
                    value={
                      customNoteMode
                        ? '__CUSTOM__'
                        : QUICK_RECEPTION_NOTES.includes(receptionNoteGlobal)
                        ? receptionNoteGlobal
                        : ''
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '__CUSTOM__') {
                        setCustomNoteMode(true);
                        if (QUICK_RECEPTION_NOTES.includes(receptionNoteGlobal)) {
                          setReceptionNoteGlobal('');
                        }
                      } else {
                        setCustomNoteMode(false);
                        setReceptionNoteGlobal(val);
                      }
                    }}
                    aria-label="Novedad de recepción"
                    className="h-8 px-2 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer shrink-0"
                  >
                    <option value="">Novedad: Sin novedad</option>
                    {QUICK_RECEPTION_NOTES.map((noteTxt) => (
                      <option key={noteTxt} value={noteTxt}>
                        {noteTxt}
                      </option>
                    ))}
                    <option value="__CUSTOM__">Escribir otra nota...</option>
                  </select>

                  {customNoteMode && (
                    <input
                      type="text"
                      value={receptionNoteGlobal}
                      onChange={(e) => setReceptionNoteGlobal(e.target.value)}
                      placeholder="Detalle novedad..."
                      className="h-8 px-2.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 w-40 sm:w-48 focus:outline-none focus:border-[#2E435B]"
                    />
                  )}

                  {/* Escáner QR Pistola USB / Código */}
                  <div className="flex items-center gap-1 flex-1 min-w-[200px]">
                    <div className="flex-1 flex items-center h-8 bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 focus-within:border-[#2E435B] focus-within:ring-2 focus-within:ring-[#D4AF37]/20">
                      <QrCode size={13} className="text-slate-500 mr-1.5 shrink-0" />
                      <input
                        ref={qrInputRef}
                        type="text"
                        value={qrScanInput}
                        onChange={(e) => setQrScanInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && qrScanInput.trim()) {
                            e.preventDefault();
                            handleQrScannedText(qrScanInput, 'QR_PISTOLA');
                          }
                        }}
                        placeholder="Escáner QR (ej. 64077-B01) + Enter"
                        className="bg-transparent text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 w-full focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => handleQrScannedText(qrScanInput, 'QR_PISTOLA')}
                      disabled={!qrScanInput.trim() || isSubmittingReception}
                      className="h-8 px-2.5 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] disabled:opacity-40 text-white text-xs font-medium cursor-pointer shrink-0"
                    >
                      QR
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowCameraScanner((prev) => !prev)}
                      className={`h-8 px-2.5 rounded-lg border text-xs font-medium flex items-center gap-1 cursor-pointer shrink-0 ${
                        showCameraScanner
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-50'
                      }`}
                      title="Activar lector QR con cámara"
                    >
                      <Camera size={13} />
                      <span className="hidden sm:inline">Cámara</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={selectedPendingObjects.length === 0 || isSubmittingReception}
                    onClick={() => confirmPackagesReception(selectedPendingObjects, 'MANUAL_MASIVO')}
                    className="h-8 px-3 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer transition-colors tabular-nums ml-auto shrink-0"
                  >
                    <CheckCircle2 size={13} />
                    <span>Confirmar ({selectedPendingObjects.length})</span>
                  </button>
                </div>

                {/* Panel desplegable de Cámara QR */}
                {showCameraScanner && (
                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row items-center gap-3">
                    <div
                      id="cdi-dispatch-qr-reader"
                      className="w-52 h-52 rounded-xl overflow-hidden border border-slate-300 dark:border-slate-700 bg-black shrink-0"
                    />
                    <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1.5">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        Lector de cámara activo
                      </div>
                      <p>
                        Apunta la cámara hacia el código QR de la etiqueta del bulto. El bulto quedará recibido de forma automática sin duplicados.
                      </p>
                      {cameraError && (
                        <p className="text-rose-600 dark:text-rose-400 font-medium">{cameraError}</p>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowCameraScanner(false)}
                        className="h-7 px-2.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                      >
                        Cerrar cámara
                      </button>
                    </div>
                  </div>
                )}

                {/* Banda compacta de paquete ubicado por escaneo directo */}
                {focusedPendingPkg && (
                  <div className="px-3 py-2 rounded-lg bg-emerald-50/90 dark:bg-emerald-950/35 border border-emerald-300 dark:border-emerald-700 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-600 text-white shrink-0">
                        <QrCode size={12} /> Paquete QR
                      </span>
                      <span className="font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                        Pedido #{focusedPendingPkg.pedidoNum} · {formatReadablePkgCode(focusedPendingPkg.codigoPaquete)}
                      </span>
                      <span className="text-slate-600 dark:text-slate-300 truncate max-w-[260px]">
                        {focusedPendingPkg.productosResumen}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        autoFocus
                        disabled={isSubmittingReception}
                        onClick={() => confirmPackagesReception([focusedPendingPkg], 'QR_ESCANEO_DIRECTO')}
                        className="h-7 px-2.5 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1 cursor-pointer"
                      >
                        <CheckCircle2 size={13} />
                        <span>Confirmar recepción</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setFocusedScannedBultoKey(null)}
                        className="h-7 px-2 rounded-md bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 cursor-pointer"
                      >
                        Quitar foco
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* CONTENEDOR AMPLIO DE BULTOS (1-2 LÍNEAS LIMPIAS POR PAQUETE) */}
              <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-2 space-y-1.5 custom-scrollbar">
                {filteredPending.length === 0 ? (
                  <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center space-y-1.5">
                    <CheckCircle2 size={28} className="text-emerald-600 dark:text-emerald-400 mx-auto" />
                    <div className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                      No hay bultos pendientes por recibir de Empaque
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 max-w-lg mx-auto">
                      Todos los bultos entregados desde Lista de Empaque coinciden como recibidos o ya fueron despachados.
                    </p>
                  </div>
                ) : (
                  filteredPending.map((pkg) => {
                    const isChecked = selectedBultoKeys.has(pkg.bultoKey);
                    const isFocusedQr = focusedScannedBultoKey === pkg.bultoKey;
                    const hasCustomNote = Boolean(perPkgNotes[pkg.bultoKey]?.trim());
                    const isNoteOpen = expandedNoteKeys.has(pkg.bultoKey);
                    return (
                      <div
                        key={pkg.bultoKey}
                        className={`rounded-lg border px-3 py-2 transition-colors ${
                          isFocusedQr
                            ? 'bg-emerald-50/55 dark:bg-emerald-950/20 border-emerald-400 dark:border-emerald-700 ring-2 ring-emerald-500/20'
                            : isChecked
                            ? 'bg-slate-50 dark:bg-slate-800/70 border-[#1E293B] dark:border-slate-500'
                            : 'bg-white dark:bg-[#111827] border-slate-200 dark:border-slate-800 hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2.5">
                          <div className="flex items-start gap-2.5 min-w-0 flex-1">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleSelectBulto(pkg.bultoKey)}
                              aria-label={`Seleccionar ${pkg.codigoPaquete} del pedido ${pkg.pedidoNum}`}
                              className="w-3.5 h-3.5 mt-0.5 rounded accent-[#1E293B] cursor-pointer shrink-0"
                            />
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex items-center gap-1.5 flex-wrap text-xs">
                                <span className="font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                                  Pedido #{pkg.pedidoNum}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-[#1E293B] text-white dark:bg-slate-100 dark:text-slate-900 font-semibold text-[11px] tabular-nums">
                                  {formatReadablePkgCode(pkg.codigoPaquete)} ({pkg.consecutivo}/{pkg.totalBultosPedido})
                                </span>
                                <span className="px-1.5 py-0.5 rounded font-mono text-[11px] bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 tabular-nums">
                                  {pkg.codigoUnicoPedido}
                                </span>
                                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                  {pkg.numeroEmpaque} / {pkg.codigoRemision}
                                </span>
                                <span className="text-slate-600 dark:text-slate-300 truncate max-w-[180px]" title={pkg.cliente}>
                                  · {pkg.cliente}
                                </span>
                              </div>
                              <div
                                className="text-xs text-slate-600 dark:text-slate-300 truncate"
                                title={pkg.productosResumen}
                              >
                                {pkg.productosResumen}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-[#FFFBEB] text-[#92400E] border border-[#FDE68A] dark:bg-amber-950/45 dark:text-amber-300 dark:border-amber-800/60 font-medium">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B]" />
                              Por recibir
                            </span>
                            <span
                              className="hidden sm:inline text-[11px] text-slate-500 dark:text-slate-400 tabular-nums"
                              title={`Entregado por ${pkg.entregadoPor} · ${formatAuditDateTime(pkg.entregadoAt)}`}
                            >
                              {formatAuditDateTime(pkg.entregadoAt)}
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleExpandNote(pkg.bultoKey)}
                              className={`h-7 px-2 rounded-md text-xs font-medium border cursor-pointer transition-colors ${
                                isNoteOpen || hasCustomNote
                                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700'
                                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50'
                              }`}
                              title="Agregar o editar nota puntual de este bulto"
                            >
                              {hasCustomNote ? 'Nota •' : 'Nota'}
                            </button>
                            <button
                              type="button"
                              disabled={isSubmittingReception}
                              onClick={() => confirmPackagesReception([pkg], 'MANUAL_INDIVIDUAL')}
                              className="h-7 px-2.5 rounded-md bg-[#1E293B] hover:bg-[#0F172A] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1 cursor-pointer transition-colors"
                            >
                              <CheckCircle2 size={12} />
                              <span>Recibir bulto</span>
                            </button>
                          </div>
                        </div>

                        {isNoteOpen && (
                          <div className="pt-1.5 pl-6 flex items-center gap-2">
                            <input
                              type="text"
                              value={perPkgNotes[pkg.bultoKey] ?? ''}
                              onChange={(e) =>
                                setPerPkgNotes((prev) => ({
                                  ...prev,
                                  [pkg.bultoKey]: e.target.value
                                }))
                              }
                              placeholder={
                                receptionNoteGlobal
                                  ? `Usando nota general: "${receptionNoteGlobal}" (o escribe nota puntual)`
                                  : 'Nota puntual de recepción para este bulto...'
                              }
                              className="flex-1 h-7 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md px-2.5 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#2E435B]"
                            />
                            <button
                              type="button"
                              onClick={() => toggleExpandNote(pkg.bultoKey)}
                              className="h-7 px-2 rounded-md text-xs text-slate-500 hover:text-slate-800 dark:text-slate-400 cursor-pointer"
                            >
                              Cerrar
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* ======================================================================== */}
          {/* ETAPA 2: RECIBIDOS EN DESPACHOS / LISTOS PARA SALIDA AL CLIENTE          */}
          {/* ======================================================================== */}
          {activeStageTab === 'ETAPA_2' && (
            <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-2.5 space-y-2.5 custom-scrollbar">
              {readyByPedidoGroups.length === 0 ? (
                <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center space-y-1.5">
                  <Truck size={28} className="text-slate-400 mx-auto" />
                  <div className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                    No hay bultos en espera de salida
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Recibe los bultos desde la pestaña Pendientes por recibir de Empaque para preparar su salida.
                  </p>
                </div>
              ) : (
                readyByPedidoGroups.map((group) => (
                  <div
                    key={group.pedidoNum}
                    className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden"
                  >
                    <div className="px-4 py-2.5 bg-slate-50/80 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <span className="text-sm font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                          Pedido #{group.pedidoNum}
                        </span>
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-mono bg-[#F1F5F9] dark:bg-slate-800 text-[#334155] dark:text-slate-200 border border-[#E2E8F0] dark:border-slate-700">
                          {group.numeroEmpaque}
                        </span>
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-mono bg-[#F1F5F9] dark:bg-slate-800 text-[#334155] dark:text-slate-200 border border-[#E2E8F0] dark:border-slate-700">
                          {group.codigoRemision}
                        </span>
                        <span className="text-xs font-medium text-slate-600 dark:text-slate-300 truncate max-w-[240px]">
                          {group.cliente}
                        </span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60 tabular-nums">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" />
                          {group.packages.length} {group.packages.length === 1 ? 'bulto en muelle' : 'bultos en muelle'}
                        </span>
                      </div>

                      <button
                        type="button"
                        disabled={group.dispatchableOrders.length === 0}
                        onClick={() => openDispatchModal(group.dispatchableOrders)}
                        className="h-8 px-3 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
                        title={
                          group.dispatchableOrders.length === 0
                            ? 'Este pedido aún no tiene órdenes transferidas en el área Despachos'
                            : 'Registrar chofer, vehículo y cerrar despacho al cliente'
                        }
                      >
                        <Truck size={14} />
                        <span>Registrar salida al cliente</span>
                      </button>
                    </div>

                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {group.packages.map((pkg) => (
                        <div
                          key={pkg.bultoKey}
                          className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                                {pkg.codigoPaquete}
                              </span>
                              <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                {pkg.bultoPositionText} · {pkg.codigoUnicoPedido}
                              </span>
                              <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 tabular-nums">
                                Recibido por {pkg.recibidoPorNombre} · {formatAuditDateTime(pkg.recibidoAt)}
                              </span>
                              {pkg.recibidoObs && (
                                <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px]">
                                  {pkg.recibidoObs}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-2xl">
                              {pkg.productosResumen}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handlePrintPkgDispatchLabel(pkg)}
                            className="h-7 px-2.5 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <Printer size={12} />
                            <span>Etiqueta</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* ======================================================================== */}
          {/* ETAPA 3: HISTORIAL AUDITADO DE RECEPCIONES Y DESPACHOS                   */}
          {/* ======================================================================== */}
          {activeStageTab === 'ETAPA_3' && (
            <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-2.5 custom-scrollbar">
              <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              {selectedPedidoFilter !== 'TODOS' && (
                <div className="px-4 py-2 bg-amber-50/80 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-800/60 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-amber-900 dark:text-amber-200 tabular-nums">
                    Filtrando solo Pedido #{selectedPedidoFilter}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedPedidoFilter('TODOS')}
                    className="h-7 px-2.5 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] text-white text-xs font-medium cursor-pointer tabular-nums"
                  >
                    Ver todo el historial ({dataset.kpis.totalUnifiedHistoryCount})
                  </button>
                </div>
              )}
              <div className="px-4 py-2.5 bg-slate-50/80 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="date"
                    value={historyDateFrom}
                    onChange={(e) => setHistoryDateFrom(e.target.value)}
                    aria-label="Fecha desde"
                    className="h-8 px-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200"
                  />
                  <input
                    type="date"
                    value={historyDateTo}
                    onChange={(e) => setHistoryDateTo(e.target.value)}
                    aria-label="Fecha hasta"
                    className="h-8 px-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200"
                  />

                  <select
                    value={historyClientFilter}
                    onChange={(e) => setHistoryClientFilter(e.target.value)}
                    aria-label="Filtrar por cliente"
                    className="h-8 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 max-w-[180px]"
                  >
                    <option value="TODOS">Todos los clientes</option>
                    {historyFilterOptions.clients.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>

                  <select
                    value={historyResponsibleFilter}
                    onChange={(e) => setHistoryResponsibleFilter(e.target.value)}
                    aria-label="Filtrar por responsable"
                    className="h-8 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 max-w-[170px]"
                  >
                    <option value="TODOS">Todos los responsables</option>
                    {historyFilterOptions.responsibles.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>

                  <select
                    value={historyStatusFilter}
                    onChange={(e) => setHistoryStatusFilter(e.target.value)}
                    aria-label="Filtrar por estado"
                    className="h-8 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200"
                  >
                    <option value="TODOS">Todos los estados</option>
                    <option value="PENDIENTE_RECEPCION">Pendiente por recibir</option>
                    <option value="RECIBIDO_DESPACHOS">Recibido en Despachos</option>
                    <option value="DESPACHADO">Despachado al cliente</option>
                  </select>

                  <select
                    value={historyOriginFilter}
                    onChange={(e) => setHistoryOriginFilter(e.target.value)}
                    aria-label="Filtrar por tipo de registro"
                    className="h-8 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200"
                  >
                    <option value="TODOS">Todos (Bultos QR + Históricos)</option>
                    <option value="BULTO_QR">Solo Bultos QR (Empaque)</option>
                    <option value="HISTORICO_PEDIDO">Solo Despachos Históricos</option>
                  </select>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={filteredHistoryRows.length === 0 || isExporting}
                    onClick={() => handleExport('EXCEL')}
                    className="h-8 px-2.5 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-40 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileSpreadsheet size={13} className="text-emerald-600" />
                    <span>Excel</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredHistoryRows.length === 0 || isExporting}
                    onClick={() => handleExport('PDF')}
                    className="h-8 px-2.5 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileText size={13} />
                    <span>PDF</span>
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      <th className="py-2 px-3">Pedido / Bulto</th>
                      <th className="py-2 px-3">Contenido</th>
                      <th className="py-2 px-3">1. Entrega Empaque</th>
                      <th className="py-2 px-3">2. Recepción Despachos</th>
                      <th className="py-2 px-3">3. Salida al Cliente</th>
                      <th className="py-2 px-3 text-center">Estado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {filteredHistoryRows.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="p-8 text-center text-slate-500 dark:text-slate-400">
                          No hay movimientos auditados con los filtros seleccionados.
                        </td>
                      </tr>
                    ) : (
                      filteredHistoryRows.slice(0, visibleRowsLimit).map((row) => {
                        const log = row.datosLogistica || {};
                        return (
                          <tr
                            key={row.bultoKey}
                            className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                          >
                            <td className="py-2.5 px-3 align-top">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                                  #{row.pedidoNum} · {row.codigoPaquete}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                    row.origenRegistro === 'HISTORICO_PEDIDO'
                                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                                      : 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300'
                                  }`}
                                >
                                  {row.origenRegistro === 'HISTORICO_PEDIDO' ? 'Histórico' : 'Bulto QR'}
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate max-w-[180px]">
                                {row.cliente}
                              </div>
                              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                                {row.numeroEmpaque} · {row.codigoRemision}
                              </div>
                            </td>

                            <td className="py-2.5 px-3 align-top max-w-[240px]">
                              <div className="text-slate-700 dark:text-slate-200 line-clamp-2">
                                {row.productosResumen}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                                {row.unidadesTotalesBulto} unds · {row.bultoPositionText}
                              </div>
                            </td>

                            <td className="py-2.5 px-3 align-top tabular-nums">
                              <div className="font-medium text-slate-800 dark:text-slate-100">
                                {row.entregadoPor || row.empacadoPor}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {formatAuditDateTime(row.entregadoAt || row.empacadoAt)}
                              </div>
                            </td>

                            <td className="py-2.5 px-3 align-top tabular-nums">
                              {row.recibidoAt ? (
                                <>
                                  <div className="font-medium text-emerald-700 dark:text-emerald-400">
                                    {row.recibidoPorNombre}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {formatAuditDateTime(row.recibidoAt)} · {row.recibidoMetodo}
                                  </div>
                                  {row.recibidoObs && (
                                    <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                                      {row.recibidoObs}
                                    </div>
                                  )}
                                </>
                              ) : (
                                <span className="text-[11px] text-amber-700 dark:text-amber-400">
                                  Pendiente de chuleo
                                </span>
                              )}
                            </td>

                            <td className="py-2.5 px-3 align-top tabular-nums">
                              {row.despachadoAt ? (
                                <>
                                  <div className="font-medium text-slate-800 dark:text-slate-100">
                                    {log.empresaTransporte || log.tipoTransporte || 'Transporte CDI'}
                                    {log.placaMarca ? ` (${log.placaMarca})` : ''}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    Chofer: {log.nombreChofer || '—'} · Aut: {row.despachadoPor || '—'}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {formatAuditDateTime(row.despachadoAt)}
                                  </div>
                                </>
                              ) : (
                                <span className="text-[11px] text-slate-400">En muelle / espera</span>
                              )}
                            </td>

                            <td className="py-2.5 px-3 align-top text-center whitespace-nowrap">
                              {row.estadoEfectivo === 'DESPACHADO' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60">
                                  <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" />
                                  Despachado
                                </span>
                              ) : row.estadoEfectivo === 'RECIBIDO_DESPACHOS' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-sky-50 text-sky-800 border border-sky-200 dark:bg-sky-950/45 dark:text-sky-300 dark:border-sky-800/60">
                                  <span className="w-1.5 h-1.5 rounded-full bg-sky-500" />
                                  En Despachos
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#FFFBEB] text-[#92400E] border border-[#FDE68A] dark:bg-amber-950/45 dark:text-amber-300 dark:border-amber-800/60">
                                  <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B]" />
                                  Por recibir
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                    {filteredHistoryRows.length > visibleRowsLimit && (
                      <tr>
                        <td colSpan={6} className="p-3 text-center">
                          <button
                            type="button"
                            onClick={() => setVisibleRowsLimit((prev) => prev + 40)}
                            className="h-8 px-4 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium cursor-pointer"
                          >
                            Cargar más registros ({filteredHistoryRows.length - visibleRowsLimit} restantes)
                          </button>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default DispatchReceptionModal;

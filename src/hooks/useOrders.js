import { useState, useEffect, useRef, useCallback } from 'react';
import localforage from 'localforage';
import CryptoJS from 'crypto-js';
import { supabase, classifySupabaseError } from '../supabaseClient';
import { deepSanitize, formatSafeErrorMessage } from '../utils/security';
import { sanitizeOrderPayload, sanitizeAlertPayload } from '../utils/inputSecurity';

const ORDERS_CACHE_KEY = 'cdi_orders_cache_v2';
const ALERTS_CACHE_KEY = 'cdi_alerts_cache_v2';
const LAST_SYNC_PRODUCCION_KEY = 'last_sync_produccion';
const MISSING_UPDATED_AT_STORAGE_KEY = 'cdi_missing_updated_at_tables_v1';
const DELTA_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 horas

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const isValidUuid = (val) => typeof val === 'string' && UUID_REGEX.test(val.trim());

/**
 * Garantiza un UUID RFC 4122 válido para columnas `uuid` en PostgreSQL.
 * Si el identificador recibido no es un UUID (ej. `PACKLIST_PED_64123` o ID temporal),
 * genera de forma determinística un UUID v5 estable entre todos los equipos de planta.
 */
const toValidDbUuid = (rawId, namespace = 'cdi-db-uuid-v5') => {
    const clean = String(rawId || '').trim();
    if (isValidUuid(clean)) return clean.toLowerCase();
    const seed = clean
        ? `${namespace}::${clean.toUpperCase()}`
        : `${namespace}::FALLBACK_${Date.now()}_${Math.random()}`;
    const hashHex = CryptoJS.SHA256(seed).toString(CryptoJS.enc.Hex);
    const chars = hashHex.slice(0, 32).split('');
    chars[12] = '5';
    const variantNibble = (parseInt(chars[16], 16) & 0x3) | 0x8;
    chars[16] = variantNibble.toString(16);
    const h = chars.join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

const isMissingColumnError = (err, colName = 'updated_at') => {
    if (!err) return false;
    const code = String(err.code || '');
    const msg = String(err.message || err.details || err.hint || '').toLowerCase();
    return (
        code === '42703' ||
        code === 'PGRST204' ||
        (msg.includes(colName.toLowerCase()) &&
            (msg.includes('does not exist') || msg.includes('column') || msg.includes('schema cache')))
    );
};

const isHttp4xxOrSchemaError = (err) => {
    if (!err) return false;
    const status = Number(err.status || err.statusCode || 0);
    const code = String(err.code || '').toUpperCase();
    if (status >= 400 && status < 500) return true;
    return ['22P02', '42703', '23505', '23502', '23503', '42501', 'PGRST204', 'PGRST102', 'PGRST116'].includes(code);
};

const logPostgrestError = (contextLabel, err) => {
    if (!err) return;
    console.error(contextLabel, {
        code: err.code || null,
        message: err.message || String(err),
        details: err.details || null,
        hint: err.hint || null
    });
};

const TRANSIENT_UI_KEYS = new Set([
    'esReconstruida',
    'updated_at',
    'openPanel',
    '_uiTemp',
    'isReadOnly'
]);

const stripUndefinedDeep = (value) => {
    if (value === undefined) return undefined;
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
        return value
            .map((item) => stripUndefinedDeep(item))
            .filter((item) => item !== undefined);
    }
    const clean = {};
    for (const [key, val] of Object.entries(value)) {
        if (val === undefined || TRANSIENT_UI_KEYS.has(key)) continue;
        const nested = stripUndefinedDeep(val);
        if (nested !== undefined) {
            clean[key] = nested;
        }
    }
    return clean;
};

const OPTIONAL_ERP_COLS = [
    'dim_1',
    'dim_2',
    'dim_3',
    'acabado_1',
    'acabado_2',
    'acabado_3',
    'caracteristicas',
    'programador',
    'nombre_proyecto',
    'categoria',
    'notas',
    'observaciones_erp',
    'fecha_asigna',
    'fecha_genera_ped'
];

const readMissingUpdatedAtTables = () => {
    const set = new Set();
    try {
        if (typeof sessionStorage !== 'undefined') {
            const raw = sessionStorage.getItem(MISSING_UPDATED_AT_STORAGE_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            if (Array.isArray(parsed)) parsed.forEach((t) => set.add(t));
        }
    } catch (_) {}
    return set;
};

const persistMissingUpdatedAtTable = (setRef, tableName) => {
    if (!setRef?.current || !tableName) return;
    setRef.current.add(tableName);
    try {
        if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(MISSING_UPDATED_AT_STORAGE_KEY, JSON.stringify(Array.from(setRef.current)));
        }
    } catch (_) {}
};

const upsertById = (baseList = [], incomingList = []) => {
    const map = new Map();
    (baseList || []).forEach((item) => {
        if (item && item.id) map.set(item.id, item);
    });
    (incomingList || []).forEach((item) => {
        if (item && item.id) map.set(item.id, item);
    });
    return Array.from(map.values());
};

/**
 * Detecta si un registro pertenece al almacenamiento maestro de Listas de Empaque
 */
const isPackingListRecord = (rowOrObj) => {
    if (!rowOrObj || typeof rowOrObj !== 'object') return false;
    const idStr = String(rowOrObj.id || '').trim().toUpperCase();
    const codeStr = String(rowOrObj.codigo_item || rowOrObj.codArticulo || '').trim().toUpperCase();
    const dataObj = rowOrObj.data_completa && typeof rowOrObj.data_completa === 'object'
        ? rowOrObj.data_completa
        : rowOrObj;
    return (
        codeStr === 'PACKING_LIST_MASTER' ||
        dataObj?.tipoRegistro === 'PACKING_LIST' ||
        idStr.startsWith('PACKLIST_')
    );
};

/**
 * Reconstruye listas de empaque desde las órdenes de planta (`produccion_pedidos`)
 * para aquellos pedidos cuyos productos ya fueron empacados / transferidos a Despachos
 * pero cuya lista de empaque original solo existía en el localStorage de otro equipo.
 */
const reconstructPackingListsFromOrders = (plantOrders = []) => {
    const byPedido = new Map();

    plantOrders.forEach((ord) => {
        if (!ord || !ord.pedidoNum) return;
        const pedNum = String(ord.pedidoNum).trim().toUpperCase();
        if (!pedNum) return;

        if (!byPedido.has(pedNum)) {
            byPedido.set(pedNum, []);
        }
        byPedido.get(pedNum).push(ord);
    });

    const reconstructed = [];

    byPedido.forEach((ordersOfPed, pedNum) => {
        // Si alguna orden ya guarda un snapshot completo de la lista de empaque, usarlo prioritariamente
        const withSnapshot = ordersOfPed.find(
            (o) => o.packingListSnapshot && typeof o.packingListSnapshot === 'object' && Array.isArray(o.packingListSnapshot.packages)
        );
        if (withSnapshot) {
            reconstructed.push({
                ...withSnapshot.packingListSnapshot,
                id: `PACKLIST_PED_${pedNum}`,
                tipoRegistro: 'PACKING_LIST',
                pedidoNum: pedNum
            });
            return;
        }

        // Verificar si al menos un producto del pedido tiene marca de haber sido empacado
        const packedOrders = ordersOfPed.filter(
            (o) => Boolean(o.packingListCompletada) || (o.resumenEmpaque && typeof o.resumenEmpaque === 'object')
        );
        if (packedOrders.length === 0) return;

        const firstOrd = packedOrders[0] || ordersOfPed[0];
        const cliente = firstOrd.cliente || 'CLIENTE GENERAL';
        const proyecto = firstOrd.nombre_proyecto || '';

        // Determinar si todos los productos del pedido en planta ya salieron de Empaque (Terminada) o siguen activos
        const allFinishedEmpaque = ordersOfPed.every((o) => {
            const area = String(o.areaActual || '').trim().toUpperCase();
            const est = String(o.estadoInterno || '').trim().toUpperCase();
            return (
                Boolean(o.packingListCompletada) ||
                area === 'DESPACHOS' ||
                area === 'DESPACHADO' ||
                est === 'DESPACHADO' ||
                est === 'ENTREGADO' ||
                Boolean(o.isTerminado)
            );
        });

        // Reconstruir los bultos a partir de `resumenEmpaque` de cada producto empacado
        const pkgMap = new Map();
        let latestTransferDate = null;

        packedOrders.forEach((o, idx) => {
            const res = o.resumenEmpaque || {};
            if (res.fechaTransferenciaDespachos) {
                if (!latestTransferDate || res.fechaTransferenciaDespachos > latestTransferDate) {
                    latestTransferDate = res.fechaTransferenciaDespachos;
                }
            }
            const bultosCodes = Array.isArray(res.bultosProducto) && res.bultosProducto.length > 0
                ? res.bultosProducto
                : [`PAQ-${String(idx + 1).padStart(2, '0')}`];

            const totalQty = Number(o.cantidad) || 1;
            const qtyPerPkg = Math.max(1, Math.round(totalQty / bultosCodes.length));

            bultosCodes.forEach((code, bIdx) => {
                const normCode = String(code || `PAQ-${bIdx + 1}`).trim().toUpperCase();
                if (!pkgMap.has(normCode)) {
                    pkgMap.set(normCode, {
                        id: `PKG_REC_${pedNum}_${pkgMap.size + 1}`,
                        consecutivo: pkgMap.size + 1,
                        tipoEmpaque: normCode.startsWith('CAJ') ? 'Caja' : normCode.startsWith('EST') ? 'Estiba' : 'Paquete',
                        codigoPaquete: normCode,
                        creadoEn: res.fechaTransferenciaDespachos || new Date().toISOString(),
                        observaciones: '',
                        items: []
                    });
                }
                const pkgObj = pkgMap.get(normCode);
                pkgObj.items.push({
                    orderId: o.id,
                    itemKey: `${o.id}__${o.codArticulo || 'S/C'}`,
                    codArticulo: o.codArticulo || o.codigo_item || 'S/C',
                    nombre: o.nombre || o.descripcion || 'PRODUCTO EMPACADO',
                    cantidadTotalPedido: totalQty,
                    cantidadTotalItem: totalQty,
                    cantidadEmpacada: bIdx === 0 ? totalQty : qtyPerPkg,
                    cantidadEnEsteBulto: bIdx === 0 ? totalQty : qtyPerPkg,
                    cantidadMostradaBulto: bIdx === 0 ? totalQty : qtyPerPkg,
                    esSubpaqueteAdicional: bIdx > 0,
                    transferidoADespachos: true,
                    fechaTransferencia: res.fechaTransferenciaDespachos || new Date().toISOString()
                });
            });
        });

        const reconstructedPackages = Array.from(pkgMap.values());
        const timestamp = latestTransferDate || new Date().toISOString();
        const existingRes = firstOrd?.resumenEmpaque || {};
        const existingLog = firstOrd?.datos_logistica || {};

        reconstructed.push({
            id: `PACKLIST_PED_${pedNum}`,
            tipoRegistro: 'PACKING_LIST',
            pedidoNum: pedNum,
            cliente,
            proyecto,
            consecutivoEmpaqueNum: existingRes.consecutivoEmpaqueNum || undefined,
            numeroEmpaque: existingRes.numeroEmpaque || existingLog.numeroEmpaque || undefined,
            codigoRemision: existingRes.codigoRemision || existingLog.guiaRemesa || undefined,
            estadoLista: allFinishedEmpaque ? 'TERMINADA' : 'ACTIVA',
            creadoEn: timestamp,
            actualizadoEn: timestamp,
            fechaCierre: allFinishedEmpaque ? timestamp : undefined,
            creadoPor: 'PLANTA / EMPAQUE',
            nextConsecutive: reconstructedPackages.length + 1,
            packages: reconstructedPackages,
            esReconstruida: true
        });
    });

    return reconstructed;
};

/**
 * Extrae el número entero de un código consecutivo tipo EMP-0005 o REM-0005
 */
const extractConsecutiveNumber = (val) => {
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) return Math.floor(val);
    const str = String(val || '').trim();
    const match = str.match(/^(?:EMP|REM)-0*(\d+)$/i);
    if (match && match[1]) {
        const parsed = parseInt(match[1], 10);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }
    return 0;
};

/**
 * Fusiona y deduplica listas de empaque por `pedidoNum`, priorizando siempre:
 * 1) Las listas reales sobre las reconstruidas
 * 2) Entre dos listas reales del mismo pedido, la que tenga fecha `actualizadoEn` / `fechaCierre` más reciente
 *    (o estado `TERMINADA` más reciente)
 * 3) Garantiza que toda lista de empaque tenga su consecutivo automático `numeroEmpaque` (EMP-XXXX) y `codigoRemision` (REM-XXXX)
 */
const mergeAndDeduplicatePackingLists = (localLists = [], remoteLists = [], reconstructedLists = []) => {
    const byPedido = new Map();

    const getTimestamp = (item) => {
        if (!item) return 0;
        const raw = item.actualizadoEn || item.fechaCierre || item.creadoEn || 0;
        const parsed = new Date(raw).getTime();
        return Number.isNaN(parsed) ? 0 : parsed;
    };

    const getCreationTimestamp = (item) => {
        if (!item) return 0;
        const raw = item.creadoEn || item.actualizadoEn || item.fechaCierre || 0;
        const parsed = new Date(raw).getTime();
        return Number.isNaN(parsed) ? 0 : parsed;
    };

    const pickBetterList = (curr, candidate) => {
        if (!curr) return candidate;
        if (!candidate) return curr;

        const preservedConsec =
            curr.consecutivoEmpaqueNum ||
            candidate.consecutivoEmpaqueNum ||
            extractConsecutiveNumber(curr.numeroEmpaque) ||
            extractConsecutiveNumber(candidate.numeroEmpaque) ||
            undefined;
        const preservedNumEmp = curr.numeroEmpaque || candidate.numeroEmpaque || undefined;
        const preservedCodRem = curr.codigoRemision || candidate.codigoRemision || undefined;

        const withPreservedSeq = (winner) => ({
            ...winner,
            consecutivoEmpaqueNum: winner.consecutivoEmpaqueNum || preservedConsec,
            numeroEmpaque: winner.numeroEmpaque || preservedNumEmp,
            codigoRemision: winner.codigoRemision || preservedCodRem
        });

        // Preferir lista real sobre lista reconstruida automáticamente
        if (curr.esReconstruida && !candidate.esReconstruida) return withPreservedSeq(candidate);
        if (!curr.esReconstruida && candidate.esReconstruida) return withPreservedSeq(curr);

        const currTime = getTimestamp(curr);
        const candTime = getTimestamp(candidate);

        // Si una está TERMINADA y su timestamp es mayor o igual, gana TERMINADA
        if (candidate.estadoLista === 'TERMINADA' && curr.estadoLista !== 'TERMINADA' && candTime >= currTime) {
            return withPreservedSeq(candidate);
        }
        if (curr.estadoLista === 'TERMINADA' && candidate.estadoLista !== 'TERMINADA' && currTime >= candTime) {
            return withPreservedSeq(curr);
        }

        if (candTime > currTime) return withPreservedSeq(candidate);
        if (currTime > candTime) return withPreservedSeq(curr);

        // En caso de empate de fecha, preferir la que tenga más bultos registrados
        const currPkgs = Array.isArray(curr.packages) ? curr.packages.length : 0;
        const candPkgs = Array.isArray(candidate.packages) ? candidate.packages.length : 0;
        return withPreservedSeq(candPkgs >= currPkgs ? candidate : curr);
    };

    const ingest = (listArr) => {
        (listArr || []).forEach((item) => {
            if (!item || typeof item !== 'object' || !item.pedidoNum) return;
            const pedNum = String(item.pedidoNum).trim().toUpperCase();
            if (!pedNum) return;
            const normalizedItem = {
                ...item,
                id: `PACKLIST_PED_${pedNum}`,
                pedidoNum: pedNum,
                tipoRegistro: 'PACKING_LIST'
            };
            const existing = byPedido.get(pedNum);
            byPedido.set(pedNum, pickBetterList(existing, normalizedItem));
        });
    };

    ingest(reconstructedLists);
    ingest(localLists);
    ingest(remoteLists);

    const mergedArr = Array.from(byPedido.values());

    // Asignación determinística de consecutivo de Número de Empaque (EMP-XXXX) y Código de Remisión (REM-XXXX)
    const usedNumbers = new Set();
    mergedArr.forEach((item) => {
        const num =
            extractConsecutiveNumber(item.consecutivoEmpaqueNum) ||
            extractConsecutiveNumber(item.numeroEmpaque) ||
            extractConsecutiveNumber(item.codigoRemision);
        if (num > 0) {
            usedNumbers.add(num);
            item.consecutivoEmpaqueNum = num;
            if (!item.numeroEmpaque) item.numeroEmpaque = `EMP-${String(num).padStart(4, '0')}`;
            if (!item.codigoRemision) item.codigoRemision = `REM-${String(num).padStart(4, '0')}`;
        }
    });

    // Ordenar cronológicamente (más antiguo primero) las listas que aún no tenían consecutivo asignado
    const missingSeqLists = mergedArr
        .filter((item) => !item.consecutivoEmpaqueNum || !item.numeroEmpaque || !item.codigoRemision)
        .sort((a, b) => {
            const diff = getCreationTimestamp(a) - getCreationTimestamp(b);
            if (diff !== 0) return diff;
            return String(a.pedidoNum).localeCompare(String(b.pedidoNum), undefined, { numeric: true });
        });

    let nextCandidate = 1;
    missingSeqLists.forEach((item) => {
        while (usedNumbers.has(nextCandidate)) {
            nextCandidate += 1;
        }
        usedNumbers.add(nextCandidate);
        item.consecutivoEmpaqueNum = nextCandidate;
        item.numeroEmpaque = item.numeroEmpaque || `EMP-${String(nextCandidate).padStart(4, '0')}`;
        item.codigoRemision = item.codigoRemision || `REM-${String(nextCandidate).padStart(4, '0')}`;
        nextCandidate += 1;
    });

    return mergedArr.sort((a, b) => getTimestamp(b) - getTimestamp(a));
};

/**
 * Detecta si un registro en `produccion_pedidos` pertenece a la extinta área
 * "Programación y Diseño" o fue volcado automáticamente desde el Excel de Ribisoft
 * sin haber sido ingresado explícitamente a planta por un usuario.
 */
export const isUnassignedErpBulkImport = (orderObj) => {
    if (!orderObj || typeof orderObj !== 'object') return false;
    if (isPackingListRecord(orderObj)) return false;

    const rawArea = String(orderObj.areaActual || '').trim().toUpperCase();
    const rawAreaField = String(orderObj.area || '').trim().toUpperCase();
    const rawId = String(orderObj.id || '').trim().toUpperCase();
    if (
        rawAreaField === 'AREA_NEUTRA' ||
        rawArea.includes('NEUTRA') ||
        rawArea.includes('BACKLOG') ||
        rawArea.includes('CONSULTA GENERAL') ||
        rawId.startsWith('NEUTRAL_')
    ) {
        return false;
    }
    if (
        rawArea.includes('PROGRAMACIÓN Y DISEÑO') ||
        rawArea.includes('PROGRAMACION Y DISENO') ||
        rawArea.includes('DISEÑO Y PROGRAMACIÓN') ||
        rawArea.includes('DISENO Y PROGRAMACION')
    ) {
        return true;
    }

    const hist = Array.isArray(orderObj.historial) ? orderObj.historial : [];
    const firstHist = hist[0] || {};
    const isFromErpImporter =
        firstHist.entrega === 'ERP RIBISOFT' ||
        firstHist.accion === 'Importación ERP Ribisoft (Ingreso Inicial)';

    if (!isFromErpImporter) return false;

    const hasPlantMoves =
        hist.length > 1 ||
        (Array.isArray(orderObj.bitacoraTurnos) && orderObj.bitacoraTurnos.length > 0) ||
        (Array.isArray(orderObj.bitacoraCalidad) && orderObj.bitacoraCalidad.length > 0) ||
        (orderObj.areaActual && orderObj.areaActual !== 'Diseño') ||
        orderObj.estadoInterno === 'DESPACHADO' ||
        Boolean(orderObj.isTerminado);

    return !hasPlantMoves;
};

export const useOrders = (hasAuthenticatedUser = false) => {
    const [orders, setOrders] = useState([]);
    const [coordinationAlerts, setCoordinationAlerts] = useState([]);
    const [isSyncingOrders, setIsSyncingOrders] = useState(false);
    const [realtimeStatus, setRealtimeStatus] = useState(() =>
        typeof navigator !== 'undefined' && navigator.onLine === false ? 'OFFLINE' : 'CONNECTING'
    );
    const [packingLists, setPackingLists] = useState(() => {
        try {
            const raw = localStorage.getItem('cdi_packing_lists_v1');
            const parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            return [];
        }
    });

    const liveBroadcastChannelRef = useRef(null);
    const packingListsRef = useRef(packingLists);
    const ordersRef = useRef([]);
    const alertsRef = useRef([]);
    const triggerDeltaSyncRef = useRef(null);
    const missingUpdatedAtTablesRef = useRef(readMissingUpdatedAtTables());
    const unsupportedOptionalErpColsRef = useRef(false);
    const rejectedSyncIdsRef = useRef(new Set());
    const pushedPackingSignaturesRef = useRef(new Set());
    const syncBackoffAttemptRef = useRef(0);
    const syncBackoffUntilRef = useRef(0);
    const wsReconnectAttemptRef = useRef(0);
    const wsReconnectTimerRef = useRef(null);
    const isSettingUpChannelsRef = useRef(false);

    const persistOrdersToCache = useCallback((nextOrders, updateSyncTimestamp = true) => {
        const safeList = Array.isArray(nextOrders) ? nextOrders : [];
        ordersRef.current = safeList;
        localforage.setItem(ORDERS_CACHE_KEY, safeList).catch(() => {});
        if (updateSyncTimestamp) {
            localforage.setItem(LAST_SYNC_PRODUCCION_KEY, new Date().toISOString()).catch(() => {});
        }
    }, []);

    const persistAlertsToCache = useCallback((nextAlerts) => {
        const safeList = Array.isArray(nextAlerts) ? nextAlerts : [];
        alertsRef.current = safeList;
        localforage.setItem(ALERTS_CACHE_KEY, safeList).catch(() => {});
    }, []);

    useEffect(() => {
        ordersRef.current = orders;
    }, [orders]);

    useEffect(() => {
        alertsRef.current = coordinationAlerts;
    }, [coordinationAlerts]);

    useEffect(() => {
        packingListsRef.current = packingLists;
        try {
            localStorage.setItem('cdi_packing_lists_v1', JSON.stringify(packingLists));
        } catch (e) {
            // Ignorar errores de cuota local
        }
    }, [packingLists]);

    const emitLiveBroadcast = (kind, action, data) => {
        try {
            if (liveBroadcastChannelRef.current) {
                liveBroadcastChannelRef.current.send({
                    type: 'broadcast',
                    event: 'cdi-live-mutation',
                    payload: {
                        kind,
                        action,
                        data,
                        sentAt: Date.now()
                    }
                });
            }
        } catch (err) {
            // No bloquear flujo principal si el broadcast falla
        }
    };

    const buildProduccionOrderPayload = (orderObject, includeOptionalCols = !unsupportedOptionalErpColsRef.current) => {
        const rawWithTs = {
            ...orderObject,
            id: toValidDbUuid(orderObject.id || orderObject.pedidoNum, 'cdi-order-v5'),
            ultimaActualizacionPlanta: new Date().toISOString()
        };
        const sanitizedOrder = stripUndefinedDeep(sanitizeOrderPayload(rawWithTs));
        if (!sanitizedOrder.id) {
            sanitizedOrder.id = toValidDbUuid(orderObject.id || orderObject.pedidoNum, 'cdi-order-v5');
        }
        const row = {
            id: sanitizedOrder.id,
            pedido_num: sanitizedOrder.pedidoNum || '',
            cliente: sanitizedOrder.cliente || '',
            codigo_item: sanitizedOrder.codArticulo || sanitizedOrder.codigo_item || null,
            areas_compartidas: Array.isArray(sanitizedOrder.areas_compartidas) ? sanitizedOrder.areas_compartidas : [],
            asignado_a: Array.isArray(sanitizedOrder.asignado_a)
                ? sanitizedOrder.asignado_a
                : (sanitizedOrder.asignado_a ? [sanitizedOrder.asignado_a] : []),
            data_completa: sanitizedOrder
        };
        if (includeOptionalCols) {
            OPTIONAL_ERP_COLS.forEach((col) => {
                if (sanitizedOrder[col] !== undefined) {
                    row[col] = sanitizedOrder[col];
                }
            });
        }
        return { row, sanitizedOrder };
    };

    const stripOptionalErpColsFromRows = (rows = []) =>
        rows.map((r) => ({
            id: r.id,
            pedido_num: r.pedido_num,
            cliente: r.cliente,
            codigo_item: r.codigo_item,
            areas_compartidas: r.areas_compartidas,
            asignado_a: r.asignado_a,
            data_completa: r.data_completa
        }));

    const buildPackingListRowAndPayload = (packingListObject) => {
        const pedNum = String(packingListObject?.pedidoNum || '').trim().toUpperCase();
        const rawFallbackId = String(packingListObject?.id || '').trim();
        const canonicalKey = pedNum ? `PACKLIST_PED_${pedNum}` : rawFallbackId;
        const dbUuid = toValidDbUuid(canonicalKey, 'cdi-packlist-v5');

        const { esReconstruida, ...cleanObj } = packingListObject || {};
        const cleanedPackages = Array.isArray(cleanObj.packages)
            ? cleanObj.packages.map((pkg) => stripUndefinedDeep({
                ...pkg,
                id: pkg?.id ? String(pkg.id).trim() : toValidDbUuid(`${canonicalKey}_${pkg?.consecutivo || Date.now()}`, 'cdi-pkg-v5')
            }))
            : [];

        const sanitizedPayload = stripUndefinedDeep(
            deepSanitize({
                ...cleanObj,
                id: canonicalKey,
                packingListUuid: dbUuid,
                pedidoNum: pedNum,
                tipoRegistro: 'PACKING_LIST',
                packages: cleanedPackages,
                actualizadoEn: packingListObject?.actualizadoEn || new Date().toISOString()
            })
        );

        const pedRow = {
            id: dbUuid,
            pedido_num: pedNum ? `PACKLIST_${pedNum}` : canonicalKey,
            cliente: sanitizedPayload.cliente || 'CLIENTE CDI',
            codigo_item: 'PACKING_LIST_MASTER',
            areas_compartidas: [],
            asignado_a: [],
            data_completa: sanitizedPayload
        };

        const alertRow = {
            id: dbUuid,
            data_completa: sanitizedPayload
        };

        return { canonicalKey, dbUuid, pedNum, sanitizedPayload, pedRow, alertRow };
    };

    const syncOrdersBatchToSupabase = async (ordersList = [], options = {}) => {
        const { silentAlerts = false } = options;
        const validItems = (Array.isArray(ordersList) ? ordersList : []).filter(
            (o) => o && (o.id || o.pedidoNum) && !rejectedSyncIdsRef.current.has(String(o.id || ''))
        );
        if (validItems.length === 0) return { count: 0 };

        let retries = 2;
        while (retries >= 0) {
            try {
                const { data: sessionData } = await supabase.auth.getSession();
                if (!sessionData?.session?.user) {
                    if (!silentAlerts) {
                        alert('🔒 Tu sesión ha expirado. Por favor vuelve a iniciar sesión para guardar cambios.');
                    }
                    return { skipped: true };
                }

                // Deduplicar por UUID final preservando la última versión de cada orden
                const builtMap = new Map();
                validItems.forEach((ord) => {
                    const built = buildProduccionOrderPayload(ord);
                    if (!rejectedSyncIdsRef.current.has(built.row.id)) {
                        builtMap.set(built.row.id, built);
                    }
                });
                const uniqueBuilt = Array.from(builtMap.values());
                if (uniqueBuilt.length === 0) return { count: 0 };

                const CHUNK_SIZE = 150;
                const syncedOrders = [];

                for (let i = 0; i < uniqueBuilt.length; i += CHUNK_SIZE) {
                    const slice = uniqueBuilt.slice(i, i + CHUNK_SIZE);
                    let rowsToUpsert = slice.map((item) => item.row);

                    let { error: dbError } = await supabase
                        .from('produccion_pedidos')
                        .upsert(rowsToUpsert, { onConflict: 'id' });

                    if (
                        dbError &&
                        !unsupportedOptionalErpColsRef.current &&
                        (String(dbError.code || '') === '42703' || String(dbError.code || '') === 'PGRST204')
                    ) {
                        unsupportedOptionalErpColsRef.current = true;
                        rowsToUpsert = stripOptionalErpColsFromRows(rowsToUpsert);
                        const retryColRes = await supabase
                            .from('produccion_pedidos')
                            .upsert(rowsToUpsert, { onConflict: 'id' });
                        dbError = retryColRes.error;
                    }

                    if (dbError) {
                        const errMsg = String(dbError.message || '');
                        if (errMsg.includes('Failed to fetch') && retries > 0) {
                            throw dbError;
                        }
                        if (isHttp4xxOrSchemaError(dbError)) {
                            slice.forEach((item) => rejectedSyncIdsRef.current.add(item.row.id));
                        }
                        logPostgrestError('DB Error al sincronizar lote de órdenes en produccion_pedidos:', dbError);
                        if (!silentAlerts) {
                            alert(formatSafeErrorMessage(dbError, 'No se pudo guardar las órdenes en la base de datos.'));
                        }
                        return { error: dbError };
                    }

                    slice.forEach((item) => syncedOrders.push(item.sanitizedOrder));
                }

                if (syncedOrders.length > 0) {
                    const updatedCache = upsertById(ordersRef.current, syncedOrders);
                    persistOrdersToCache(updatedCache, true);
                    syncedOrders.forEach((ord) => emitLiveBroadcast('ORDER', 'UPSERT', ord));
                }

                return { count: syncedOrders.length };
            } catch (e) {
                if (String(e?.message || '').includes('Failed to fetch') && retries > 0) {
                    retries--;
                    await new Promise((res) => setTimeout(res, 1000));
                    continue;
                }
                logPostgrestError('Error al sincronizar lote de órdenes:', e);
                if (!silentAlerts) {
                    alert(formatSafeErrorMessage(e, 'Error de red al sincronizar las órdenes. Verifica tu conexión.'));
                }
                return { error: e };
            }
        }
        return { count: 0 };
    };

    const syncOrderToSupabase = async (orderObject, isDelete = false) => {
        if (!orderObject || (!orderObject.id && !orderObject.pedidoNum)) return;

        if (!isDelete) {
            await syncOrdersBatchToSupabase([orderObject]);
            return;
        }

        const targetUuid = isValidUuid(orderObject.id)
            ? String(orderObject.id).trim().toLowerCase()
            : toValidDbUuid(orderObject.id || orderObject.pedidoNum, 'cdi-order-v5');

        let retries = 2;
        while (retries >= 0) {
            try {
                const { data: sessionData } = await supabase.auth.getSession();
                if (!sessionData?.session?.user) {
                    alert('🔒 Tu sesión ha expirado. Por favor vuelve a iniciar sesión para guardar cambios.');
                    return;
                }

                const { error: dbError } = await supabase
                    .from('produccion_pedidos')
                    .delete()
                    .eq('id', targetUuid);

                if (dbError) {
                    if (String(dbError.message || '').includes('Failed to fetch') && retries > 0) {
                        retries--;
                        await new Promise((res) => setTimeout(res, 1000));
                        continue;
                    }
                    logPostgrestError('DB Error al eliminar orden en produccion_pedidos:', dbError);
                    alert(formatSafeErrorMessage(dbError, 'No se pudo eliminar la orden en la base de datos.'));
                    break;
                }

                const filteredCache = (ordersRef.current || []).filter(
                    (o) => o && o.id !== orderObject.id && o.id !== targetUuid
                );
                persistOrdersToCache(filteredCache, true);
                emitLiveBroadcast('ORDER', 'DELETE', { id: orderObject.id });
                break;
            } catch (e) {
                if (String(e?.message || '').includes('Failed to fetch') && retries > 0) {
                    retries--;
                    await new Promise((res) => setTimeout(res, 1000));
                    continue;
                }
                logPostgrestError('Error al eliminar orden:', e);
                alert(formatSafeErrorMessage(e, 'Error de red al eliminar la orden. Verifica tu conexión.'));
                break;
            }
        }
    };

    const syncAlertsBatchToSupabase = async (alertsList = [], options = {}) => {
        const { silentAlerts = false } = options;
        const validItems = (Array.isArray(alertsList) ? alertsList : []).filter((a) => a && a.id);
        if (validItems.length === 0) return { count: 0 };

        try {
            const { data: sessionData } = await supabase.auth.getSession();
            if (!sessionData?.session?.user) return { skipped: true };

            const rowsMap = new Map();
            const sanitizedMap = new Map();

            validItems.forEach((alertObject) => {
                const sanitizedAlert = stripUndefinedDeep(sanitizeAlertPayload(alertObject));
                const dbUuid = toValidDbUuid(sanitizedAlert.id || alertObject.id, 'cdi-alert-v5');
                if (rejectedSyncIdsRef.current.has(dbUuid)) return;
                sanitizedAlert.id = dbUuid;
                rowsMap.set(dbUuid, { id: dbUuid, data_completa: sanitizedAlert });
                sanitizedMap.set(dbUuid, sanitizedAlert);
            });

            const rows = Array.from(rowsMap.values());
            if (rows.length === 0) return { count: 0 };

            const { error: dbError } = await supabase
                .from('coordinacion_alertas')
                .upsert(rows, { onConflict: 'id' });

            if (dbError) {
                if (isHttp4xxOrSchemaError(dbError)) {
                    rows.forEach((r) => rejectedSyncIdsRef.current.add(r.id));
                }
                logPostgrestError('DB Error al sincronizar lote de alertas:', dbError);
                if (!silentAlerts) {
                    alert(formatSafeErrorMessage(dbError, 'No se pudieron guardar las alertas en la base de datos.'));
                }
                return { error: dbError };
            }

            const syncedAlerts = Array.from(sanitizedMap.values());
            persistAlertsToCache(upsertById(alertsRef.current, syncedAlerts));
            syncedAlerts.forEach((al) => emitLiveBroadcast('ALERT', 'UPSERT', al));
            return { count: syncedAlerts.length };
        } catch (e) {
            logPostgrestError('Error al sincronizar lote de alertas:', e);
            return { error: e };
        }
    };

    const syncAlertToSupabase = async (alertObject, isDelete = false) => {
        if (!alertObject || !alertObject.id) return;
        if (!isDelete) {
            await syncAlertsBatchToSupabase([alertObject]);
            return;
        }
        try {
            const { data: sessionData } = await supabase.auth.getSession();
            if (!sessionData?.session?.user) return;

            const dbUuid = toValidDbUuid(alertObject.id, 'cdi-alert-v5');
            const { error: dbError } = await supabase
                .from('coordinacion_alertas')
                .delete()
                .eq('id', dbUuid);

            if (dbError) {
                logPostgrestError('DB Error al eliminar alerta:', dbError);
                alert(formatSafeErrorMessage(dbError, 'No se pudo eliminar la alerta en la base de datos.'));
                return;
            }
            persistAlertsToCache(
                (alertsRef.current || []).filter((a) => a && a.id !== alertObject.id && a.id !== dbUuid)
            );
            emitLiveBroadcast('ALERT', 'DELETE', { id: alertObject.id });
        } catch (e) {
            logPostgrestError('Error al eliminar alerta:', e);
        }
    };

    const syncPackingListsBatchToSupabase = async (packingListsInput = []) => {
        const validLists = (Array.isArray(packingListsInput) ? packingListsInput : []).filter(
            (item) => item && (item.id || item.pedidoNum)
        );
        if (validLists.length === 0) return { count: 0 };

        try {
            const { data: sessionData } = await supabase.auth.getSession();
            if (!sessionData?.session?.user) return { skipped: true };

            const builtByUuid = new Map();
            validLists.forEach((item) => {
                const built = buildPackingListRowAndPayload(item);
                if (
                    rejectedSyncIdsRef.current.has(built.canonicalKey) ||
                    rejectedSyncIdsRef.current.has(built.dbUuid)
                ) {
                    return;
                }
                builtByUuid.set(built.dbUuid, built);
            });

            const entries = Array.from(builtByUuid.values());
            if (entries.length === 0) return { count: 0 };

            const pedRows = entries.map((e) => e.pedRow);
            const alertRows = entries.map((e) => e.alertRow);

            // 1. Guardado primario en lote en `produccion_pedidos` (UUID determinístico válido + onConflict 'id')
            try {
                const { error: pedErr } = await supabase
                    .from('produccion_pedidos')
                    .upsert(pedRows, { onConflict: 'id' });

                if (pedErr) {
                    if (isHttp4xxOrSchemaError(pedErr)) {
                        entries.forEach((e) => {
                            rejectedSyncIdsRef.current.add(e.canonicalKey);
                            rejectedSyncIdsRef.current.add(e.dbUuid);
                        });
                    }
                    logPostgrestError('Error guardando lista de empaque en produccion_pedidos:', pedErr);
                }
            } catch (pedEx) {
                logPostgrestError('Excepción guardando lista de empaque en produccion_pedidos:', pedEx);
            }

            // 2. Guardado secundario en lote en `coordinacion_alertas` sin encadenar `.catch()`
            try {
                const { error: alertErr } = await supabase
                    .from('coordinacion_alertas')
                    .upsert(alertRows, { onConflict: 'id' });

                if (alertErr) {
                    logPostgrestError('Aviso guardando respaldo de lista de empaque en coordinacion_alertas:', alertErr);
                }
            } catch (alertEx) {
                logPostgrestError('Excepción guardando respaldo en coordinacion_alertas:', alertEx);
            }

            // 3. Emitir actualización en vivo sin bloquear por respaldo
            entries.forEach((e) => {
                emitLiveBroadcast('PACKING_LIST', 'UPSERT', e.sanitizedPayload);
            });

            return { count: entries.length };
        } catch (e) {
            logPostgrestError('Error al sincronizar lista de empaque:', e);
            return { error: e };
        }
    };

    const syncPackingListToSupabase = async (packingListObject, isDelete = false) => {
        if (!packingListObject || (!packingListObject.id && !packingListObject.pedidoNum)) return;

        if (!isDelete) {
            await syncPackingListsBatchToSupabase([packingListObject]);
            return;
        }

        try {
            const { data: sessionData } = await supabase.auth.getSession();
            if (!sessionData?.session?.user) return;

            const pedNum = String(packingListObject.pedidoNum || '').trim().toUpperCase();
            const canonicalKey = pedNum ? `PACKLIST_PED_${pedNum}` : String(packingListObject.id);
            const dbUuid = toValidDbUuid(canonicalKey, 'cdi-packlist-v5');

            const idsToDelete = new Set([dbUuid]);
            if (isValidUuid(packingListObject.id)) {
                idsToDelete.add(String(packingListObject.id).trim().toLowerCase());
            }
            if (isValidUuid(packingListObject.packingListUuid)) {
                idsToDelete.add(String(packingListObject.packingListUuid).trim().toLowerCase());
            }
            const uuidList = Array.from(idsToDelete);

            try {
                const { error: delPedErr } = await supabase
                    .from('produccion_pedidos')
                    .delete()
                    .in('id', uuidList);
                if (delPedErr) {
                    logPostgrestError('Error eliminando lista de empaque en produccion_pedidos:', delPedErr);
                }
            } catch (delPedEx) {
                logPostgrestError('Excepción eliminando lista de empaque en produccion_pedidos:', delPedEx);
            }

            try {
                const { error: delAlertErr } = await supabase
                    .from('coordinacion_alertas')
                    .delete()
                    .in('id', uuidList);
                if (delAlertErr) {
                    logPostgrestError('Aviso eliminando respaldo de lista de empaque en coordinacion_alertas:', delAlertErr);
                }
            } catch (delAlertEx) {
                logPostgrestError('Excepción eliminando respaldo en coordinacion_alertas:', delAlertEx);
            }

            emitLiveBroadcast('PACKING_LIST', 'DELETE', {
                id: canonicalKey,
                packingListUuid: dbUuid,
                pedidoNum: pedNum
            });
        } catch (e) {
            logPostgrestError('Error al sincronizar lista de empaque:', e);
        }
    };

    useEffect(() => {
        if (!hasAuthenticatedUser) {
            triggerDeltaSyncRef.current = null;
            liveBroadcastChannelRef.current = null;
            if (wsReconnectTimerRef.current) {
                clearTimeout(wsReconnectTimerRef.current);
                wsReconnectTimerRef.current = null;
            }
            setIsSyncingOrders(false);
            return undefined;
        }

        let isMounted = true;
        let isFetchingProduccion = false;
        let lastFetchProduccionAt = 0;

        const parsePedidosRows = (rows = []) => {
            const validPlantOrders = [];
            const remotePackingListsFromPedidos = [];
            const autoImportedIdsToPurge = [];

            for (const row of rows) {
                if (!row?.data_completa || typeof row.data_completa !== 'object') continue;
                const d = { ...row.data_completa };

                if (isPackingListRecord(row) || isPackingListRecord(d)) {
                    if (d.pedidoNum) {
                        const normalizedPed = String(d.pedidoNum).trim().toUpperCase();
                        const canonicalKey = `PACKLIST_PED_${normalizedPed}`;
                        remotePackingListsFromPedidos.push({
                            ...d,
                            id: canonicalKey,
                            packingListUuid: isValidUuid(row.id)
                                ? row.id.toLowerCase()
                                : toValidDbUuid(canonicalKey, 'cdi-packlist-v5'),
                            pedidoNum: normalizedPed,
                            tipoRegistro: 'PACKING_LIST'
                        });
                    }
                    continue;
                }

                if (row.codigo_item && !d.codArticulo) {
                    d.codArticulo = row.codigo_item;
                    d.codigo_item = row.codigo_item;
                }
                if (row.pedido_num && !d.pedidoNum) {
                    d.pedidoNum = row.pedido_num;
                }
                if (row.cliente && !d.cliente) {
                    d.cliente = row.cliente;
                }
                if (!d.id || !d.pedidoNum) continue;

                if (isUnassignedErpBulkImport(d)) {
                    autoImportedIdsToPurge.push(row.id || d.id);
                    continue;
                }

                validPlantOrders.push(d);
            }

            return { validPlantOrders, remotePackingListsFromPedidos, autoImportedIdsToPurge };
        };

        const syncPackingListsWithOrders = (finalOrders, remotePackingFromPedidos = [], remotePackingFromAlertas = [], isFullSync = false) => {
            const allRemotePacking = [...remotePackingFromAlertas, ...remotePackingFromPedidos];
            const reconstructedFromOrders = reconstructPackingListsFromOrders(finalOrders);
            const currentLocalLists = packingListsRef.current || [];
            const mergedPackingLists = mergeAndDeduplicatePackingLists(
                currentLocalLists,
                allRemotePacking,
                reconstructedFromOrders
            );

            setPackingLists(mergedPackingLists);

            if (isFullSync) {
                const remotePedidosSet = new Set(
                    remotePackingFromPedidos.map(p => String(p.pedidoNum || '').trim().toUpperCase())
                );
                const listsToPushToCloud = mergedPackingLists.filter(item => {
                    const ped = String(item.pedidoNum || '').trim().toUpperCase();
                    if (!ped) return false;
                    const canonicalKey = `PACKLIST_PED_${ped}`;
                    const dbUuid = toValidDbUuid(canonicalKey, 'cdi-packlist-v5');
                    if (
                        rejectedSyncIdsRef.current.has(canonicalKey) ||
                        rejectedSyncIdsRef.current.has(dbUuid)
                    ) {
                        return false;
                    }
                    const signature = `${ped}::${item.actualizadoEn || item.fechaCierre || ''}::${Array.isArray(item.packages) ? item.packages.length : 0}`;
                    if (pushedPackingSignaturesRef.current.has(signature)) {
                        return false;
                    }
                    if (!remotePedidosSet.has(ped)) return true;
                    const remoteMatch = remotePackingFromPedidos.find(
                        r => String(r.pedidoNum || '').trim().toUpperCase() === ped
                    );
                    if (!remoteMatch) return true;
                    const localTime = new Date(item.actualizadoEn || item.fechaCierre || 0).getTime() || 0;
                    const remoteTime = new Date(remoteMatch.actualizadoEn || remoteMatch.fechaCierre || 0).getTime() || 0;
                    return localTime > remoteTime;
                });

                if (listsToPushToCloud.length > 0) {
                    listsToPushToCloud.forEach((item) => {
                        const ped = String(item.pedidoNum || '').trim().toUpperCase();
                        const signature = `${ped}::${item.actualizadoEn || item.fechaCierre || ''}::${Array.isArray(item.packages) ? item.packages.length : 0}`;
                        pushedPackingSignaturesRef.current.add(signature);
                    });
                    syncPackingListsBatchToSupabase(listsToPushToCloud);
                }
            }
        };

        // 1. Carga instantánea Cache-First (0 ms) desde localforage al abrir o iniciar sesión
        const hydrateFromLocalCache = async () => {
            try {
                const [cachedOrders, cachedAlerts] = await Promise.all([
                    localforage.getItem(ORDERS_CACHE_KEY),
                    localforage.getItem(ALERTS_CACHE_KEY)
                ]);
                if (!isMounted) return;
                if (Array.isArray(cachedOrders) && cachedOrders.length > 0 && ordersRef.current.length === 0) {
                    ordersRef.current = cachedOrders;
                    setOrders(cachedOrders);
                }
                if (Array.isArray(cachedAlerts) && cachedAlerts.length > 0 && alertsRef.current.length === 0) {
                    alertsRef.current = cachedAlerts;
                    setCoordinationAlerts(cachedAlerts);
                }
            } catch (_) {}
        };

        // 2. Sincronización Híbrida Cache-First + Delta Sync (con fallback ligero, backoff y candado de sesión)
        const fetchProduccion = async (force = false) => {
            const now = Date.now();
            if (!hasAuthenticatedUser || isFetchingProduccion) return { skipped: true };
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                if (isMounted) setRealtimeStatus('OFFLINE');
                return { skipped: true, offline: true };
            }
            if (!force && syncBackoffUntilRef.current > now) {
                return { skipped: true, backoff: true };
            }
            if (!force && lastFetchProduccionAt > 0 && now - lastFetchProduccionAt < 120000) {
                return { skipped: true };
            }
            isFetchingProduccion = true;
            if (isMounted) setIsSyncingOrders(true);

            const applySyncBackoff = (kind, contextLabel, errObj) => {
                if (kind === 'NETWORK') {
                    const attempt = Math.min(syncBackoffAttemptRef.current, 5);
                    const delay = Math.min(60000, 2000 * Math.pow(2, attempt));
                    syncBackoffAttemptRef.current = attempt + 1;
                    syncBackoffUntilRef.current = Date.now() + delay;
                    if (isMounted) setRealtimeStatus('OFFLINE');
                    return true;
                }
                if (kind === 'AUTH_RLS') {
                    syncBackoffUntilRef.current = Date.now() + 60000;
                    console.warn(contextLabel, errObj?.code || errObj?.status || errObj?.message || 'RLS/Auth');
                    return true;
                }
                return false;
            };

            try {
                // Bloqueo estricto sin sesión: evitar consultas 401/403 en pantalla de login con persistSession: false
                const { data: sessionData } = await supabase.auth.getSession();
                if (!sessionData?.session?.user) {
                    return { skipped: true };
                }

                // Leer caché y timestamp de última sincronización en localforage
                const [cachedOrdersRaw, cachedAlertsRaw, lastSyncIso] = await Promise.all([
                    localforage.getItem(ORDERS_CACHE_KEY),
                    localforage.getItem(ALERTS_CACHE_KEY),
                    localforage.getItem(LAST_SYNC_PRODUCCION_KEY)
                ]);

                const cachedOrders = Array.isArray(ordersRef.current) && ordersRef.current.length > 0
                    ? ordersRef.current
                    : (Array.isArray(cachedOrdersRaw) ? cachedOrdersRaw : []);
                const cachedAlerts = Array.isArray(alertsRef.current) && alertsRef.current.length > 0
                    ? alertsRef.current
                    : (Array.isArray(cachedAlertsRaw) ? cachedAlertsRaw : []);

                if (isMounted && cachedOrders.length > 0 && ordersRef.current.length === 0) {
                    ordersRef.current = cachedOrders;
                    setOrders(cachedOrders);
                }
                if (isMounted && cachedAlerts.length > 0 && alertsRef.current.length === 0) {
                    alertsRef.current = cachedAlerts;
                    setCoordinationAlerts(cachedAlerts);
                }

                const lastSyncMs = lastSyncIso ? new Date(lastSyncIso).getTime() : 0;
                const hasValidDeltaWindow =
                    cachedOrders.length > 0 &&
                    Number.isFinite(lastSyncMs) &&
                    lastSyncMs > 0 &&
                    (now - lastSyncMs) < DELTA_MAX_AGE_MS;

                let finalOrders = cachedOrders;
                let remotePackingListsFromPedidos = [];
                let autoImportedIdsToPurge = [];
                let isFullSync = false;
                let syncMode = 'FULL';
                let abortedByNetworkOrRls = false;

                if (hasValidDeltaWindow) {
                    // Margen de 5s para tolerar pequeñas diferencias de reloj cliente/servidor
                    const deltaCursor = new Date(Math.max(0, lastSyncMs - 5000)).toISOString();
                    let useActiveLightFallback = missingUpdatedAtTablesRef.current.has('produccion_pedidos');

                    if (!useActiveLightFallback) {
                        try {
                            const { data: deltaRows, error: deltaErr } = await supabase
                                .from('produccion_pedidos')
                                .select('id, pedido_num, codigo_item, cliente, data_completa, updated_at')
                                .gt('updated_at', deltaCursor)
                                .limit(1000);

                            if (deltaErr) {
                                const errKind = classifySupabaseError(deltaErr);
                                if (errKind === 'MISSING_COLUMN' || isMissingColumnError(deltaErr, 'updated_at')) {
                                    persistMissingUpdatedAtTable(missingUpdatedAtTablesRef, 'produccion_pedidos');
                                    useActiveLightFallback = true;
                                } else if (applySyncBackoff(errKind, 'Aviso Delta Sync produccion_pedidos (reintento diferido):', deltaErr)) {
                                    abortedByNetworkOrRls = true;
                                } else {
                                    console.warn('Aviso consulta delta produccion_pedidos, usando fallback activo:', deltaErr?.message);
                                    useActiveLightFallback = true;
                                }
                            } else {
                                syncMode = 'DELTA';
                                const parsed = parsePedidosRows(deltaRows || []);
                                remotePackingListsFromPedidos = parsed.remotePackingListsFromPedidos;
                                autoImportedIdsToPurge = parsed.autoImportedIdsToPurge;
                                finalOrders = upsertById(cachedOrders, parsed.validPlantOrders);
                            }
                        } catch (errDelta) {
                            const errKind = classifySupabaseError(errDelta);
                            if (errKind === 'MISSING_COLUMN' || isMissingColumnError(errDelta, 'updated_at')) {
                                persistMissingUpdatedAtTable(missingUpdatedAtTablesRef, 'produccion_pedidos');
                                useActiveLightFallback = true;
                            } else if (applySyncBackoff(errKind, 'Aviso excepción Delta Sync produccion_pedidos:', errDelta)) {
                                abortedByNetworkOrRls = true;
                            } else {
                                console.warn('Aviso excepción delta produccion_pedidos, usando fallback activo:', errDelta?.message);
                                useActiveLightFallback = true;
                            }
                        }
                    }

                    // Fallback seguro si `updated_at` aún no existe en la tabla: carga ligera SOLO de pedidos activos (excluye DESPACHADO)
                    if (!abortedByNetworkOrRls && useActiveLightFallback) {
                        syncMode = 'ACTIVE_FALLBACK';
                        let activeRows = [];
                        let from = 0;
                        const step = 1000;
                        const MAX_ACTIVE_GUARD = 2500;
                        let hasMore = true;

                        while (hasMore && activeRows.length < MAX_ACTIVE_GUARD) {
                            const { data: batchData, error: eActive } = await supabase
                                .from('produccion_pedidos')
                                .select('id, pedido_num, codigo_item, cliente, data_completa')
                                .or('data_completa->>estadoInterno.is.null,data_completa->>estadoInterno.neq.DESPACHADO')
                                .range(from, from + step - 1);

                            if (eActive) {
                                const errKind = classifySupabaseError(eActive);
                                if (applySyncBackoff(errKind, 'Aviso fallback ligero pedidos activos:', eActive)) {
                                    abortedByNetworkOrRls = true;
                                } else {
                                    console.warn('Aviso fallback ligero pedidos activos:', eActive.message);
                                }
                                hasMore = false;
                            } else if (!batchData || batchData.length === 0) {
                                hasMore = false;
                            } else {
                                activeRows = activeRows.concat(batchData);
                                from += step;
                                if (batchData.length < step) hasMore = false;
                            }
                        }

                        if (!abortedByNetworkOrRls) {
                            const parsedActive = parsePedidosRows(activeRows);
                            remotePackingListsFromPedidos = parsedActive.remotePackingListsFromPedidos;
                            autoImportedIdsToPurge = parsedActive.autoImportedIdsToPurge;

                            const activeRemoteIds = new Set(parsedActive.validPlantOrders.map(o => o.id));
                            // Detectar si algún pedido previamente activo en caché fue despachado o borrado (consulta puntual por IDs)
                            const missingActiveIds = cachedOrders
                                .filter(o => o && isValidUuid(o.id) && o.estadoInterno !== 'DESPACHADO' && !activeRemoteIds.has(o.id))
                                .map(o => o.id)
                                .slice(0, 100);

                            let reconciledUpdates = [];
                            const deletedIds = new Set();
                            if (missingActiveIds.length > 0) {
                                try {
                                    const { data: checkedRows } = await supabase
                                        .from('produccion_pedidos')
                                        .select('id, pedido_num, codigo_item, cliente, data_completa')
                                        .in('id', missingActiveIds);
                                    const foundMap = new Map((checkedRows || []).map(r => [r.id, r]));
                                    missingActiveIds.forEach(id => {
                                        if (!foundMap.has(id)) deletedIds.add(id);
                                    });
                                    reconciledUpdates = parsePedidosRows(checkedRows || []).validPlantOrders;
                                } catch (_) {}
                            }

                            const baseWithoutDeleted = cachedOrders.filter(o => o && !deletedIds.has(o.id));
                            finalOrders = upsertById(
                                upsertById(baseWithoutDeleted, reconciledUpdates),
                                parsedActive.validPlantOrders
                            );
                        }
                    }
                } else {
                    // Carga inicial sin caché o caché con más de 24 horas
                    isFullSync = true;
                    syncMode = 'FULL';
                    let allPedidosRows = [];
                    let from = 0;
                    const step = 1000;
                    const MAX_ROWS_GUARD = 4000;
                    let hasMore = true;

                    while (hasMore && allPedidosRows.length < MAX_ROWS_GUARD) {
                        const { data: batchData, error: e1 } = await supabase
                            .from('produccion_pedidos')
                            .select('id, pedido_num, codigo_item, cliente, data_completa')
                            .range(from, from + step - 1);

                        if (e1) {
                            const errKind = classifySupabaseError(e1);
                            if (applySyncBackoff(errKind, 'Aviso carga inicial Pedidos (reintento diferido):', e1)) {
                                abortedByNetworkOrRls = true;
                            } else {
                                console.warn('Aviso carga Pedidos:', e1?.message || e1);
                            }
                            hasMore = false;
                        } else if (!batchData || batchData.length === 0) {
                            hasMore = false;
                        } else {
                            allPedidosRows = allPedidosRows.concat(batchData);
                            from += step;
                            if (batchData.length < step) hasMore = false;
                        }
                    }

                    if (!abortedByNetworkOrRls) {
                        const parsedFull = parsePedidosRows(allPedidosRows);
                        finalOrders = parsedFull.validPlantOrders;
                        remotePackingListsFromPedidos = parsedFull.remotePackingListsFromPedidos;
                        autoImportedIdsToPurge = parsedFull.autoImportedIdsToPurge;
                    }
                }

                if (abortedByNetworkOrRls) {
                    return { mode: 'BACKOFF_SKIPPED', count: finalOrders.length };
                }

                if (isMounted) {
                    setOrders(finalOrders);
                    persistOrdersToCache(finalOrders, true);
                }

                if (autoImportedIdsToPurge.length > 0) {
                    const validPurgeIds = autoImportedIdsToPurge.filter(isValidUuid);
                    if (validPurgeIds.length > 0) {
                        (async () => {
                            try {
                                for (let i = 0; i < validPurgeIds.length; i += 200) {
                                    const chunk = validPurgeIds.slice(i, i + 200);
                                    const { error: purgeErr } = await supabase
                                        .from('produccion_pedidos')
                                        .delete()
                                        .in('id', chunk);
                                    if (purgeErr) {
                                        logPostgrestError('Aviso purgando autoImportedIds:', purgeErr);
                                        break;
                                    }
                                }
                            } catch (purgeEx) {
                                logPostgrestError('Excepción purgando autoImportedIds:', purgeEx);
                            }
                        })();
                    }
                }

                // Sincronización ligera de alertas de coordinación (delta si soporta `updated_at`, sino fallback limitado)
                let remotePackingListsFromAlertas = [];
                try {
                    let alertasData = null;
                    let usedAlertDelta = false;
                    if (
                        hasValidDeltaWindow &&
                        cachedAlerts.length > 0 &&
                        !missingUpdatedAtTablesRef.current.has('coordinacion_alertas')
                    ) {
                        const deltaCursor = new Date(Math.max(0, lastSyncMs - 5000)).toISOString();
                        const { data: deltaAlertas, error: alertDeltaErr } = await supabase
                            .from('coordinacion_alertas')
                            .select('id, data_completa, updated_at')
                            .gt('updated_at', deltaCursor)
                            .limit(200);
                        if (alertDeltaErr) {
                            if (isMissingColumnError(alertDeltaErr, 'updated_at')) {
                                persistMissingUpdatedAtTable(missingUpdatedAtTablesRef, 'coordinacion_alertas');
                            }
                        } else if (deltaAlertas) {
                            alertasData = deltaAlertas;
                            usedAlertDelta = true;
                        }
                    }
                    if (!usedAlertDelta) {
                        const { data: allAlertas } = await supabase
                            .from('coordinacion_alertas')
                            .select('data_completa')
                            .limit(500);
                        alertasData = allAlertas;
                    }

                    if (alertasData) {
                        const parsedRows = alertasData
                            .map(row => row.data_completa)
                            .filter(a => a && typeof a === 'object' && a.id);
                        const incomingAlerts = parsedRows.filter(a => a.tipoRegistro !== 'PACKING_LIST' && a.pedidoNum);
                        remotePackingListsFromAlertas = parsedRows.filter(a => a.tipoRegistro === 'PACKING_LIST' && a.pedidoNum);
                        const nextAlerts = usedAlertDelta
                            ? upsertById(cachedAlerts, incomingAlerts)
                            : incomingAlerts;
                        if (isMounted) {
                            setCoordinationAlerts(nextAlerts);
                            persistAlertsToCache(nextAlerts);
                        }
                    }
                } catch (_) {}

                if (isMounted) {
                    syncPackingListsWithOrders(
                        finalOrders,
                        remotePackingListsFromPedidos,
                        remotePackingListsFromAlertas,
                        isFullSync
                    );
                }

                lastFetchProduccionAt = Date.now();
                syncBackoffAttemptRef.current = 0;
                syncBackoffUntilRef.current = 0;
                return { mode: syncMode, count: finalOrders.length };
            } catch (err) {
                const errKind = classifySupabaseError(err);
                if (errKind === 'NETWORK') {
                    const attempt = Math.min(syncBackoffAttemptRef.current, 5);
                    syncBackoffAttemptRef.current = attempt + 1;
                    syncBackoffUntilRef.current = Date.now() + Math.min(60000, 2000 * Math.pow(2, attempt));
                    if (isMounted) setRealtimeStatus('OFFLINE');
                } else {
                    console.warn('Aviso al sincronizar producción:', err?.message || err);
                }
                return { error: err };
            } finally {
                isFetchingProduccion = false;
                if (isMounted) setIsSyncingOrders(false);
            }
        };

        triggerDeltaSyncRef.current = () => fetchProduccion(true);

        // Arranque inmediato: primero pintar desde caché local (0 ms) y luego sincronizar delta
        hydrateFromLocalCache().then(() => {
            if (isMounted) fetchProduccion(true);
        });
        
        const { data: authListener } = supabase.auth.onAuthStateChange((event) => {
            if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
                syncBackoffAttemptRef.current = 0;
                syncBackoffUntilRef.current = 0;
                hydrateFromLocalCache().then(() => {
                    if (isMounted) fetchProduccion(true);
                });
            }
        });

        const handleForceSyncEvent = () => {
            syncBackoffAttemptRef.current = 0;
            syncBackoffUntilRef.current = 0;
            fetchProduccion(true);
        };

        const applyIncomingOrder = (newData) => {
            if (!newData || !newData.id) return;
            if (isPackingListRecord(newData)) {
                setPackingLists(prev => mergeAndDeduplicatePackingLists(prev, [newData], []));
                return;
            }
            if (isUnassignedErpBulkImport(newData)) return;

            setOrders(prev => {
                const idx = prev.findIndex(o => o.id === newData.id);
                const next = idx >= 0
                    ? prev.map((o, i) => (i === idx ? newData : o))
                    : [...prev, newData];
                persistOrdersToCache(next, true);
                return next;
            });
        };

        const removeOrderById = (oldId) => {
            if (!oldId) return;
            const matchesPacking = (p) =>
                p &&
                (p.id === oldId ||
                    p.packingListUuid === oldId ||
                    toValidDbUuid(p.id, 'cdi-packlist-v5') === oldId);

            if (String(oldId).startsWith('PACKLIST_') || (packingListsRef.current || []).some(matchesPacking)) {
                setPackingLists(prev => prev.filter(p => !matchesPacking(p)));
            } else {
                setOrders(prev => {
                    const next = prev.filter(o => o.id !== oldId);
                    persistOrdersToCache(next, true);
                    return next;
                });
            }
        };

        const handleProduccionPayload = async (payload) => {
            if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
                let newData = payload.new?.data_completa;
                const rowId = payload.new?.id;

                // Si Supabase Realtime truncó `data_completa` por tamaño de JSONB, consultamos la fila puntual
                if ((!newData || !newData.id) && rowId) {
                    try {
                        const { data: singleRow } = await supabase
                            .from('produccion_pedidos')
                            .select('id, pedido_num, codigo_item, cliente, data_completa')
                            .eq('id', rowId)
                            .single();
                        if (singleRow?.data_completa) {
                            newData = singleRow.data_completa;
                        }
                    } catch (_) {}
                }

                if (newData) {
                    applyIncomingOrder(newData);
                }
            } else if (payload.eventType === 'DELETE') {
                removeOrderById(payload.old?.id);
            }
        };

        const handleAlertasPayload = async (payload) => {
            if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
                let newData = payload.new?.data_completa;
                const rowId = payload.new?.id;
                if ((!newData || !newData.id) && rowId) {
                    try {
                        const { data: singleAlert } = await supabase
                            .from('coordinacion_alertas')
                            .select('id, data_completa')
                            .eq('id', rowId)
                            .single();
                        if (singleAlert?.data_completa) {
                            newData = singleAlert.data_completa;
                        }
                    } catch (_) {}
                }
                if (!newData || !newData.id) {
                    return;
                }

                if (newData.tipoRegistro === 'PACKING_LIST') {
                    setPackingLists(prev => mergeAndDeduplicatePackingLists(prev, [newData], []));
                    return;
                }
                
                setCoordinationAlerts(prev => {
                    const idx = prev.findIndex(a => a.id === newData.id);
                    const next = idx >= 0
                        ? prev.map((a, i) => (i === idx ? newData : a))
                        : [...prev, newData];
                    persistAlertsToCache(next);
                    return next;
                });
            } else if (payload.eventType === 'DELETE') {
                const oldId = payload.old?.id;
                if (oldId) {
                    setCoordinationAlerts(prev => {
                        const next = prev.filter(a => a.id !== oldId);
                        persistAlertsToCache(next);
                        return next;
                    });
                    setPackingLists(prev => prev.filter(
                        p => p && p.id !== oldId && p.packingListUuid !== oldId && toValidDbUuid(p.id, 'cdi-packlist-v5') !== oldId
                    ));
                }
            }
        };

        let subPedidos = null;
        let subAlertas = null;
        let liveBroadcastChannel = null;

        const clearReconnectTimer = () => {
            if (wsReconnectTimerRef.current) {
                clearTimeout(wsReconnectTimerRef.current);
                wsReconnectTimerRef.current = null;
            }
        };

        const cleanupRealtimeChannels = () => {
            clearReconnectTimer();
            isSettingUpChannelsRef.current = false;
            if (subPedidos) {
                supabase.removeChannel(subPedidos);
                subPedidos = null;
            }
            if (subAlertas) {
                supabase.removeChannel(subAlertas);
                subAlertas = null;
            }
            if (liveBroadcastChannel) {
                supabase.removeChannel(liveBroadcastChannel);
                liveBroadcastChannel = null;
            }
            liveBroadcastChannelRef.current = null;
        };

        const scheduleRealtimeReconnect = () => {
            if (!isMounted || !hasAuthenticatedUser) return;
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                if (isMounted) setRealtimeStatus('OFFLINE');
                return;
            }
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            if (wsReconnectTimerRef.current) return;

            const attempt = Math.min(wsReconnectAttemptRef.current, 5);
            const baseDelay = Math.min(30000, 2000 * Math.pow(2, attempt));
            const jitter = Math.floor(Math.random() * 600);
            wsReconnectAttemptRef.current = attempt + 1;

            wsReconnectTimerRef.current = setTimeout(() => {
                wsReconnectTimerRef.current = null;
                if (!isMounted || !hasAuthenticatedUser) return;
                if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
                setupRealtimeChannels();
            }, baseDelay + jitter);
        };

        const setupRealtimeChannels = () => {
            if (!isMounted || !hasAuthenticatedUser || isSettingUpChannelsRef.current) return;
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                if (isMounted) setRealtimeStatus('OFFLINE');
                return;
            }
            isSettingUpChannelsRef.current = true;
            try {
                cleanupRealtimeChannels();
                isSettingUpChannelsRef.current = true;

                subPedidos = supabase.channel('pedidos-channel-v2')
                    .on('postgres_changes', { event: '*', schema: 'public', table: 'produccion_pedidos' }, handleProduccionPayload)
                    .subscribe((status) => {
                        if (!isMounted) return;
                        if (status === 'SUBSCRIBED') {
                            wsReconnectAttemptRef.current = 0;
                            setRealtimeStatus('CONNECTED');
                        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
                            setRealtimeStatus(navigator.onLine === false ? 'OFFLINE' : 'CONNECTING');
                            scheduleRealtimeReconnect();
                        } else if (status === 'CLOSED') {
                            setRealtimeStatus(navigator.onLine === false ? 'OFFLINE' : 'CONNECTING');
                        }
                    });

                subAlertas = supabase.channel('alertas-channel-v2')
                    .on('postgres_changes', { event: '*', schema: 'public', table: 'coordinacion_alertas' }, handleAlertasPayload)
                    .subscribe();

                liveBroadcastChannel = supabase.channel('cdi-live-sync-v2', {
                    config: { broadcast: { self: false } }
                })
                    .on('broadcast', { event: 'cdi-live-mutation' }, ({ payload }) => {
                        if (!payload) return;
                        if (payload.kind === 'ORDER') {
                            if (payload.action === 'DELETE' && payload.data?.id) {
                                removeOrderById(payload.data.id);
                            } else if (payload.data) {
                                applyIncomingOrder(payload.data);
                            }
                        } else if (payload.kind === 'ALERT') {
                            if (payload.action === 'DELETE' && payload.data?.id) {
                                setCoordinationAlerts(prev => {
                                    const next = prev.filter(a => a.id !== payload.data.id);
                                    persistAlertsToCache(next);
                                    return next;
                                });
                            } else if (payload.data?.id) {
                                setCoordinationAlerts(prev => {
                                    const exists = prev.some(a => a.id === payload.data.id);
                                    const next = exists
                                        ? prev.map(a => (a.id === payload.data.id ? payload.data : a))
                                        : [...prev, payload.data];
                                    persistAlertsToCache(next);
                                    return next;
                                });
                            }
                        } else if (payload.kind === 'PACKING_LIST') {
                            if (payload.action === 'DELETE') {
                                setPackingLists(prev => prev.filter(
                                    p =>
                                        p.id !== payload.data?.id &&
                                        p.packingListUuid !== payload.data?.packingListUuid &&
                                        String(p.pedidoNum).toUpperCase() !== String(payload.data?.pedidoNum).toUpperCase()
                                ));
                            } else if (payload.data) {
                                setPackingLists(prev => mergeAndDeduplicatePackingLists(prev, [payload.data], []));
                            }
                        }
                    })
                    .subscribe();

                liveBroadcastChannelRef.current = liveBroadcastChannel;
            } finally {
                isSettingUpChannelsRef.current = false;
            }
        };

        const handleVisibilityOrFocus = () => {
            if (!isMounted || !hasAuthenticatedUser) return;
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                clearReconnectTimer();
                return;
            }
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                setRealtimeStatus('OFFLINE');
                return;
            }
            if (!subPedidos) {
                setupRealtimeChannels();
            }
            fetchProduccion(false);
        };

        const handleOnline = () => {
            if (!isMounted || !hasAuthenticatedUser) return;
            syncBackoffAttemptRef.current = 0;
            syncBackoffUntilRef.current = 0;
            wsReconnectAttemptRef.current = 0;
            setRealtimeStatus('CONNECTING');
            setupRealtimeChannels();
            fetchProduccion(false);
        };

        const handleOffline = () => {
            if (!isMounted) return;
            setRealtimeStatus('OFFLINE');
            cleanupRealtimeChannels();
        };

        setupRealtimeChannels();

        // Reconexión segura de Realtime tras restaurar la página desde Back-Forward Cache (bfcache)
        const handlePageShow = (event) => {
            if (!isMounted || !hasAuthenticatedUser) return;
            if (event?.persisted) {
                wsReconnectAttemptRef.current = 0;
                setRealtimeStatus(navigator.onLine === false ? 'OFFLINE' : 'CONNECTING');
                setupRealtimeChannels();
                fetchProduccion(false);
            }
        };

        const handlePageHide = (event) => {
            if (event?.persisted) {
                cleanupRealtimeChannels();
            }
        };

        if (typeof window !== 'undefined') {
            window.addEventListener('cdi-erp-synced', handleForceSyncEvent);
            window.addEventListener('cdi-force-sync', handleForceSyncEvent);
            window.addEventListener('online', handleOnline);
            window.addEventListener('offline', handleOffline);
            window.addEventListener('pageshow', handlePageShow);
            window.addEventListener('pagehide', handlePageHide);
            document.addEventListener('visibilitychange', handleVisibilityOrFocus);
        }

        return () => {
            isMounted = false;
            triggerDeltaSyncRef.current = null;
            cleanupRealtimeChannels();
            authListener?.subscription?.unsubscribe();
            if (typeof window !== 'undefined') {
                window.removeEventListener('cdi-erp-synced', handleForceSyncEvent);
                window.removeEventListener('cdi-force-sync', handleForceSyncEvent);
                window.removeEventListener('online', handleOnline);
                window.removeEventListener('offline', handleOffline);
                window.removeEventListener('pageshow', handlePageShow);
                window.removeEventListener('pagehide', handlePageHide);
                document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
            }
        };
    }, [hasAuthenticatedUser, persistOrdersToCache, persistAlertsToCache]);

    const syncNowDelta = useCallback(async () => {
        if (triggerDeltaSyncRef.current) {
            return await triggerDeltaSyncRef.current();
        }
        return { skipped: true };
    }, []);

    return {
        orders,
        setOrders,
        coordinationAlerts,
        setCoordinationAlerts,
        packingLists,
        setPackingLists,
        syncOrderToSupabase,
        syncOrdersBatchToSupabase,
        syncAlertToSupabase,
        syncAlertsBatchToSupabase,
        syncPackingListToSupabase,
        syncPackingListsBatchToSupabase,
        syncNowDelta,
        isSyncingOrders,
        realtimeStatus
    };
};

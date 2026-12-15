import CryptoJS from 'crypto-js';
import { supabase, classifySupabaseError } from '../supabaseClient';
import { parseCdiQRCodePayload } from './qrPayloadParser';
import { sanitizePlantText } from './inputSecurity';

let auditTableUnsupported = false;

const normalizeUpper = (val) => String(val || '').trim().toUpperCase();

const isOrderInDespachosStage = (ord) => {
  if (!ord || typeof ord !== 'object') return false;
  const area = normalizeUpper(ord.areaActual);
  const est = normalizeUpper(ord.estadoInterno);
  return (
    area === 'DESPACHOS' ||
    area === 'DESPACHADO' ||
    area === 'DESPACHADOS' ||
    est === 'DESPACHADO' ||
    est === 'ENTREGADO' ||
    Boolean(ord.packingListCompletada)
  );
};

const isOrderDispatched = (ord) => {
  if (!ord || typeof ord !== 'object') return false;
  const est = normalizeUpper(ord.estadoInterno);
  const area = normalizeUpper(ord.areaActual);
  return (
    est === 'DESPACHADO' ||
    est === 'ENTREGADO' ||
    area === 'DESPACHADO' ||
    area === 'DESPACHADOS' ||
    (area === 'DESPACHOS' && Boolean(ord.isTerminado) && Boolean(ord.fechaDespacho))
  );
};

/**
 * Formatea fecha/hora ISO-8601 a formato compacto legible en planta (es-CO).
 */
export const formatAuditDateTime = (isoOrDate) => {
  if (!isoOrDate) return '—';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  return d.toLocaleString('es-CO', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
};

/**
 * Construye el dataset consolidado de trazabilidad de bultos entre Empaque y Despachos,
 * cruzando `packingLists` y `orders` en complejidad O(N).
 */
export const buildDispatchPackagesDataset = (packingLists = [], orders = []) => {
  const safeLists = Array.isArray(packingLists) ? packingLists : [];
  const safeOrders = Array.isArray(orders) ? orders : [];

  const ordersById = new Map();
  const ordersByPedido = new Map();

  for (let i = 0; i < safeOrders.length; i++) {
    const o = safeOrders[i];
    if (!o || typeof o !== 'object') continue;
    if (o.id) ordersById.set(String(o.id), o);
    const pedKey = normalizeUpper(o.pedidoNum);
    if (pedKey) {
      if (!ordersByPedido.has(pedKey)) ordersByPedido.set(pedKey, []);
      ordersByPedido.get(pedKey).push(o);
    }
  }

  const allDeliveredPackages = [];
  const pendingPackages = [];
  const receivedReadyPackages = [];
  const dispatchedPackages = [];
  const pedidoChipsMap = new Map();
  const coveredOrderIds = new Set();

  for (let i = 0; i < safeLists.length; i++) {
    const list = safeLists[i];
    if (!list || typeof list !== 'object') continue;
    const pedNum = normalizeUpper(list.pedidoNum);
    if (!pedNum) continue;

    const pkgs = Array.isArray(list.packages) ? list.packages : [];
    if (pkgs.length === 0) continue;

    const pedidoOrders = ordersByPedido.get(pedNum) || [];
    const totalBultosPedido = pkgs.length;
    const isListTerminada = normalizeUpper(list.estadoLista) === 'TERMINADA';

    for (let pIdx = 0; pIdx < pkgs.length; pIdx++) {
      const pkg = pkgs[pIdx];
      if (!pkg || typeof pkg !== 'object') continue;

      const items = Array.isArray(pkg.items) ? pkg.items : [];
      const consecutivo = Number(pkg.consecutivo) || pIdx + 1;
      const numPadded = String(consecutivo).padStart(2, '0');
      const tipoEmpaque = String(pkg.tipoEmpaque || 'PAQUETE').trim().toUpperCase();
      const codigoPaquete = String(pkg.codigoPaquete || `${tipoEmpaque} #${numPadded}`).trim().toUpperCase();
      const codigoUnicoPedido = String(pkg.codigoUnicoPedido || `${pedNum}-B${numPadded}`).trim().toUpperCase();
      const pkgId = String(pkg.id || `${pedNum}_B${numPadded}`);
      const bultoKey = `${pedNum}__${pkgId}`;

      // Asociar órdenes del pedido vinculadas directamente a este bulto (por orderId o por código/nombre)
      const linkedMap = new Map();
      for (let k = 0; k < items.length; k++) {
        const it = items[k];
        if (!it) continue;
        if (it.orderId && ordersById.has(String(it.orderId))) {
          const match = ordersById.get(String(it.orderId));
          linkedMap.set(match.id, match);
        } else if (it.codArticulo) {
          const codTarget = normalizeUpper(it.codArticulo);
          pedidoOrders.forEach((po) => {
            if (normalizeUpper(po.codArticulo || po.codigo_item) === codTarget) {
              linkedMap.set(po.id, po);
            }
          });
        }
      }
      const linkedOrders = linkedMap.size > 0 ? Array.from(linkedMap.values()) : pedidoOrders;

      const anyItemFlaggedDelivered =
        Boolean(pkg.entregadoADespachos) ||
        isListTerminada ||
        items.some((it) => Boolean(it?.transferidoADespachos));
      const anyOrderInDespachos = linkedOrders.some((ord) => isOrderInDespachosStage(ord));

      // Solo ingresan al módulo de Despachos los bultos ya entregados / transferidos o cerrados por Empaque
      if (!anyItemFlaggedDelivered && !anyOrderInDespachos) {
        continue;
      }

      const firstDispatchedOrder = linkedOrders.find((ord) => isOrderDispatched(ord));
      const allLinkedDispatched =
        linkedOrders.length > 0 && linkedOrders.every((ord) => isOrderDispatched(ord));

      const isDispatched =
        normalizeUpper(pkg.estado_bulto) === 'DESPACHADO' ||
        Boolean(pkg.despachado_at) ||
        allLinkedDispatched;

      const isReceived =
        !isDispatched &&
        (Boolean(pkg.recibido_despachos_at) ||
          normalizeUpper(pkg.estado_bulto) === 'RECIBIDO_DESPACHOS');

      const estadoEfectivo = isDispatched
        ? 'DESPACHADO'
        : isReceived
        ? 'RECIBIDO_DESPACHOS'
        : 'PENDIENTE_RECEPCION';

      const unidadesTotalesBulto = items.reduce(
        (acc, it) =>
          acc +
          (Number(it?.cantidadMostradaBulto ?? it?.cantidadEnEsteBulto ?? it?.cantidadEmpacada) || 0),
        0
      );

      const productosResumen = items
        .map((it) => {
          const qty =
            Number(it?.cantidadMostradaBulto ?? it?.cantidadEnEsteBulto ?? it?.cantidadEmpacada) || 1;
          const label = it?.subpaqueteLabel ? ` (${it.subpaqueteLabel})` : '';
          return `${it?.codArticulo || 'S/C'} · ${it?.nombre || 'Producto'}${label} × ${qty}`;
        })
        .join(' | ');

      const firstTransferAt =
        items.find((it) => it?.fechaTransferencia)?.fechaTransferencia ||
        linkedOrders.find((o) => o?.resumenEmpaque?.fechaTransferenciaDespachos)?.resumenEmpaque
          ?.fechaTransferenciaDespachos ||
        null;

      const empacadoPor =
        pkg.empacadoPor || list.cerradoPor || list.creadoPor || 'EMPAQUE';
      const empacadoAt = pkg.fechaEmpaque || pkg.creadoEn || list.creadoEn || null;
      const entregadoPor = pkg.entregadoDespachosPor || list.cerradoPor || empacadoPor;
      const entregadoAt = pkg.entregadoDespachosAt || firstTransferAt || list.fechaCierre || empacadoAt;

      const despachadoLog =
        pkg.datos_logistica ||
        firstDispatchedOrder?.datos_logistica ||
        null;
      const despachadoAt =
        pkg.despachado_at ||
        firstDispatchedOrder?.fechaDespacho ||
        null;
      const despachadoPor =
        pkg.despachado_por ||
        despachadoLog?.despachadoPor ||
        firstDispatchedOrder?.historial?.find((h) =>
          String(h?.accion || '').toLowerCase().includes('despacho final')
        )?.supervisor ||
        null;

      const numeroEmpaque =
        list.numeroEmpaque ||
        despachadoLog?.numeroEmpaque ||
        linkedOrders.find((o) => o?.resumenEmpaque?.numeroEmpaque)?.resumenEmpaque?.numeroEmpaque ||
        'EMP-0001';
      const codigoRemision =
        list.codigoRemision ||
        despachadoLog?.guiaRemesa ||
        linkedOrders.find((o) => o?.resumenEmpaque?.codigoRemision)?.resumenEmpaque?.codigoRemision ||
        'REM-0001';

      const record = {
        origenRegistro: 'BULTO_QR',
        bultoKey,
        packingListId: list.id,
        pkgId,
        pedidoNum: pedNum,
        cliente: list.cliente || linkedOrders[0]?.cliente || 'CLIENTE GENERAL',
        proyecto: list.proyecto || linkedOrders[0]?.nombre_proyecto || '',
        numeroEmpaque,
        codigoRemision,
        consecutivo,
        totalBultosPedido,
        bultoPositionText: pkg.bultoPositionText || `Bulto ${consecutivo} de ${totalBultosPedido}`,
        codigoPaquete,
        codigoUnicoPedido,
        tipoEmpaque,
        observacionesEmpaque: pkg.observaciones || '',
        items,
        unidadesTotalesBulto: unidadesTotalesBulto || items.length || 1,
        productosResumen,
        empacadoPor,
        empacadoAt,
        entregadoPor,
        entregadoAt,
        estadoEfectivo,
        recibidoAt: pkg.recibido_despachos_at || null,
        recibidoPorNombre: pkg.recibido_despachos_por_nombre || pkg.recibido_despachos_por || null,
        recibidoPorEmail: pkg.recibido_despachos_por_email || null,
        recibidoPorUid: pkg.recibido_despachos_por_uid || null,
        recibidoObs: pkg.recibido_despachos_obs || '',
        recibidoMetodo: pkg.recibido_despachos_metodo || (pkg.recibido_despachos_at ? 'MANUAL' : null),
        despachadoAt,
        despachadoPor,
        datosLogistica: despachadoLog,
        linkedOrders,
        rawList: list,
        rawPkg: pkg
      };

      allDeliveredPackages.push(record);
      linkedOrders.forEach((lo) => {
        if (lo?.id) coveredOrderIds.add(String(lo.id));
      });

      if (estadoEfectivo === 'DESPACHADO') {
        dispatchedPackages.push(record);
      } else if (estadoEfectivo === 'RECIBIDO_DESPACHOS') {
        receivedReadyPackages.push(record);
      } else {
        pendingPackages.push(record);
      }

      if (!pedidoChipsMap.has(pedNum)) {
        pedidoChipsMap.set(pedNum, {
          pedidoNum: pedNum,
          cliente: record.cliente,
          numeroEmpaque,
          codigoRemision,
          totalDelivered: 0,
          pendingCount: 0,
          receivedCount: 0,
          dispatchedCount: 0,
          latestActivityMs: 0
        });
      }
      const chip = pedidoChipsMap.get(pedNum);
      chip.totalDelivered += 1;
      if (estadoEfectivo === 'PENDIENTE_RECEPCION') chip.pendingCount += 1;
      else if (estadoEfectivo === 'RECIBIDO_DESPACHOS') chip.receivedCount += 1;
      else chip.dispatchedCount += 1;

      const ts = Math.max(
        new Date(record.despachadoAt || 0).getTime() || 0,
        new Date(record.recibidoAt || 0).getTime() || 0,
        new Date(record.entregadoAt || 0).getTime() || 0
      );
      if (ts > chip.latestActivityMs) chip.latestActivityMs = ts;
    }
  }

  const sortByPedidoAndSeq = (a, b) => {
    const pedCmp = String(b.pedidoNum).localeCompare(String(a.pedidoNum), undefined, { numeric: true });
    if (pedCmp !== 0) return pedCmp;
    return (a.consecutivo || 0) - (b.consecutivo || 0);
  };

  pendingPackages.sort(sortByPedidoAndSeq);
  receivedReadyPackages.sort(sortByPedidoAndSeq);
  dispatchedPackages.sort(
    (a, b) => (new Date(b.despachadoAt || 0).getTime() || 0) - (new Date(a.despachadoAt || 0).getTime() || 0)
  );

  const ordersChipsSummary = Array.from(pedidoChipsMap.values()).sort((a, b) => {
    if ((b.pendingCount > 0) !== (a.pendingCount > 0)) return b.pendingCount > 0 ? 1 : -1;
    return b.latestActivityMs - a.latestActivityMs;
  });

  // Incorporar todos los despachos históricos de órdenes en `orders` (ej. los 354 despachos previos al módulo de bultos QR)
  const historicalOrderDispatches = [];
  for (let i = 0; i < safeOrders.length; i++) {
    const ord = safeOrders[i];
    if (!ord || typeof ord !== 'object') continue;
    const isConvergedClone =
      Boolean(ord.master_id) && ['Ensamble', 'Empaque', 'Despachos'].includes(ord.areaActual);
    if (isConvergedClone) continue;
    if (ord.estadoInterno !== 'DESPACHADO') continue;
    if (ord.id && coveredOrderIds.has(String(ord.id))) continue;

    const pedNum = normalizeUpper(ord.pedidoNum || 'S/N');
    const log = ord.datos_logistica && typeof ord.datos_logistica === 'object' ? ord.datos_logistica : {};
    const histArr = Array.isArray(ord.historial) ? ord.historial : [];
    const dispatchHist = [...histArr]
      .reverse()
      .find((h) => String(h?.accion || '').toLowerCase().includes('despacho'));
    const empaqueHist = [...histArr]
      .reverse()
      .find(
        (h) =>
          String(h?.entrega || '').toUpperCase().includes('EMPAQUE') ||
          String(h?.accion || '').toLowerCase().includes('empaque') ||
          String(h?.accion || '').toLowerCase().includes('despachos')
      );

    const recObj = ord.recepcionDespachos && typeof ord.recepcionDespachos === 'object'
      ? ord.recepcionDespachos
      : null;

    const numeroEmpaque =
      log.numeroEmpaque || ord.resumenEmpaque?.numeroEmpaque || 'HISTÓRICO';
    const codigoRemision =
      log.guiaRemesa ||
      ord.guia_despacho ||
      ord.resumenEmpaque?.codigoRemision ||
      `REM-${pedNum}`;

    const despachadoAt =
      log.fechaSalidaIso || ord.fechaDespacho || dispatchHist?.fecha || ord.fechaEntregaPrometida || null;
    const despachadoPor =
      log.despachadoPor || dispatchHist?.supervisor || 'DESPACHOS';
    const entregadoPor =
      empaqueHist?.supervisor || empaqueHist?.entrega || 'EMPAQUE / PLANTA';
    const entregadoAt =
      ord.resumenEmpaque?.fechaTransferenciaDespachos || empaqueHist?.fecha || despachadoAt;

    const qty = Number(ord.cantidad) || 1;
    const bultosProd = Array.isArray(ord.resumenEmpaque?.bultosProducto)
      ? ord.resumenEmpaque.bultosProducto
      : [];

    historicalOrderDispatches.push({
      origenRegistro: 'HISTORICO_PEDIDO',
      bultoKey: `HIST_ORD__${ord.id || `${pedNum}_${i}`}`,
      packingListId: null,
      pkgId: ord.id || `${pedNum}_${i}`,
      orderId: ord.id || null,
      pedidoNum: pedNum,
      cliente: ord.cliente || 'CLIENTE GENERAL',
      proyecto: ord.nombre_proyecto || '',
      numeroEmpaque,
      codigoRemision,
      consecutivo: 1,
      totalBultosPedido: ord.resumenEmpaque?.totalBultosPedido || 1,
      bultoPositionText: bultosProd.length > 0 ? bultosProd.join(', ') : 'Despacho histórico',
      codigoPaquete: bultosProd[0] || `ÍTEM ${ord.codArticulo || 'S/C'}`,
      codigoUnicoPedido: ord.codArticulo || pedNum,
      tipoEmpaque: 'HISTÓRICO',
      observacionesEmpaque: '',
      items: [
        {
          orderId: ord.id,
          codArticulo: ord.codArticulo || 'S/C',
          nombre: ord.nombre || 'PRODUCTO DESPACHADO',
          cantidadMostradaBulto: qty,
          cantidadEnEsteBulto: qty,
          cantidadEmpacada: qty
        }
      ],
      unidadesTotalesBulto: qty,
      productosResumen: `${ord.codArticulo || 'S/C'} · ${ord.nombre || 'Producto'} × ${qty}`,
      empacadoPor: entregadoPor,
      empacadoAt: entregadoAt,
      entregadoPor,
      entregadoAt,
      estadoEfectivo: 'DESPACHADO',
      recibidoAt: recObj?.ultimoRecibidoAt || null,
      recibidoPorNombre: recObj?.recibidoPorNombre || null,
      recibidoPorEmail: recObj?.recibidoPorEmail || null,
      recibidoPorUid: recObj?.recibidoPorUid || null,
      recibidoObs: recObj?.observacion || '',
      recibidoMetodo: recObj ? 'AUDITADO' : 'HISTÓRICO',
      despachadoAt,
      despachadoPor,
      datosLogistica: log,
      linkedOrders: [ord],
      rawList: null,
      rawPkg: null
    });
  }

  historicalOrderDispatches.sort(
    (a, b) => (new Date(b.despachadoAt || 0).getTime() || 0) - (new Date(a.despachadoAt || 0).getTime() || 0)
  );

  const unifiedHistoryRows = [...allDeliveredPackages, ...historicalOrderDispatches];

  return {
    allDeliveredPackages,
    pendingPackages,
    receivedReadyPackages,
    dispatchedPackages,
    historicalOrderDispatches,
    unifiedHistoryRows,
    ordersChipsSummary,
    kpis: {
      totalDelivered: allDeliveredPackages.length,
      pendingCount: pendingPackages.length,
      receivedReadyCount: receivedReadyPackages.length,
      dispatchedCount: dispatchedPackages.length,
      historicalDispatchedCount: historicalOrderDispatches.length,
      totalUnifiedHistoryCount: unifiedHistoryRows.length,
      totalDispatchedUnifiedCount: dispatchedPackages.length + historicalOrderDispatches.length
    }
  };
};

/**
 * Localiza un bulto físico exacto a partir de texto escaneado (cámara o pistola USB).
 */
export const findPackageByScannedQr = (rawText = '', candidatePackages = []) => {
  const raw = String(rawText || '').trim();
  if (!raw || !Array.isArray(candidatePackages) || candidatePackages.length === 0) return null;

  const cleanUpper = raw.replace(/^#/, '').trim().toUpperCase();
  const normalizedShort = cleanUpper.replace(/^([A-Z0-9]{3,12})['/](B\d{1,3})$/i, '$1-$2');

  // 1. Coincidencia directa por código único de bulto (ej. 64006-B01) o ID interno
  const directMatch = candidatePackages.find((p) => {
    const uCod = normalizeUpper(p.codigoUnicoPedido);
    const uPkg = normalizeUpper(p.pkgId);
    const uKey = normalizeUpper(p.bultoKey);
    return (
      uCod === cleanUpper ||
      uCod === normalizedShort ||
      uPkg === cleanUpper ||
      uPkg === normalizedShort ||
      uKey === cleanUpper ||
      uKey === normalizedShort
    );
  });
  if (directMatch) return directMatch;

  // 2. Parsear URL ?cdi_doc=1&tipo=EMPAQUE... o ?qr=EMPAQUE... o etiqueta texto plano
  const parsed = parseCdiQRCodePayload(raw);
  if (!parsed || parsed.type === 'UNKNOWN') return null;

  const pedTarget = normalizeUpper(parsed.pedidoNum);
  const pkgTarget = normalizeUpper(parsed.codigoPaquete);
  const bultoNum = Number(parsed.bultoNum) || 0;

  const samePedido = pedTarget
    ? candidatePackages.filter((p) => normalizeUpper(p.pedidoNum) === pedTarget)
    : candidatePackages;

  if (samePedido.length === 0) return null;

  if (pkgTarget) {
    const byCode = samePedido.find(
      (p) =>
        normalizeUpper(p.codigoPaquete) === pkgTarget ||
        normalizeUpper(p.codigoUnicoPedido) === pkgTarget
    );
    if (byCode) return byCode;
  }

  if (bultoNum > 0) {
    const byNum = samePedido.find((p) => Number(p.consecutivo) === bultoNum);
    if (byNum) return byNum;
  }

  if (samePedido.length === 1 && parsed.type === 'EMPAQUE') {
    return samePedido[0];
  }

  return null;
};

/**
 * Señal sonora discreta con Web Audio API al escanear/recibir un bulto.
 */
export const playDispatchBeep = (kind = 'ok') => {
  try {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = kind === 'ok' ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(kind === 'ok' ? 880 : 280, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (kind === 'ok' ? 0.14 : 0.25));
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (kind === 'ok' ? 0.15 : 0.26));
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 350);
  } catch (_) {}
};

const toDeterministicAuditUuid = (bultoKey) => {
  const hashHex = CryptoJS.SHA256(`cdi-dispatch-audit-v1::${normalizeUpper(bultoKey)}`).toString(
    CryptoJS.enc.Hex
  );
  const chars = hashHex.slice(0, 32).split('');
  chars[12] = '5';
  const variantNibble = (parseInt(chars[16], 16) & 0x3) | 0x8;
  chars[16] = variantNibble.toString(16);
  const h = chars.join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

/**
 * Sincroniza la auditoría de bultos recibidos/despachados en `public.despachos_logistica`
 * respetando candado de sesión y sin bucles de error si las columnas SQL nuevas aún no se aplican.
 */
export const syncDispatchPackagesAuditToSupabase = async (
  auditPackages = [],
  hasAuthenticatedUser = false
) => {
  if (!hasAuthenticatedUser || auditTableUnsupported) return { skipped: true };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { skipped: true };

  const valid = (Array.isArray(auditPackages) ? auditPackages : []).filter(
    (p) => p && p.bultoKey && p.pedidoNum
  );
  if (valid.length === 0) return { count: 0 };

  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session?.user) return { skipped: true };

    const rows = valid.map((p) => ({
      id: toDeterministicAuditUuid(p.bultoKey),
      bulto_key: sanitizePlantText(p.bultoKey, { maxLength: 140, allowNewlines: false }),
      pedido_num: sanitizePlantText(p.pedidoNum, { maxLength: 60, allowNewlines: false }),
      numero_empaque: sanitizePlantText(p.numeroEmpaque || '', { maxLength: 40, allowNewlines: false }),
      codigo_remision: sanitizePlantText(p.codigoRemision || '', { maxLength: 40, allowNewlines: false }),
      bulto_id: sanitizePlantText(p.pkgId || '', { maxLength: 100, allowNewlines: false }),
      codigo_paquete: sanitizePlantText(p.codigoPaquete || '', { maxLength: 60, allowNewlines: false }),
      codigo_unico_bulto: sanitizePlantText(p.codigoUnicoPedido || '', { maxLength: 60, allowNewlines: false }),
      bulto_consecutivo: Number(p.consecutivo) || 1,
      total_bultos: Number(p.totalBultosPedido) || 1,
      tipo_empaque: sanitizePlantText(p.tipoEmpaque || 'PAQUETE', { maxLength: 40, allowNewlines: false }),
      cliente: sanitizePlantText(p.cliente || '', { maxLength: 160, allowNewlines: false }),
      estado_bulto: p.estadoEfectivo || 'RECIBIDO_DESPACHOS',
      empacado_por: sanitizePlantText(p.empacadoPor || '', { maxLength: 100, allowNewlines: false }),
      empacado_at: p.empacadoAt || null,
      entregado_despachos_at: p.entregadoAt || null,
      entregado_despachos_por: sanitizePlantText(p.entregadoPor || '', { maxLength: 100, allowNewlines: false }),
      recibido_despachos_at: p.recibidoAt || null,
      recibido_despachos_por: sanitizePlantText(p.recibidoPorNombre || '', { maxLength: 100, allowNewlines: false }),
      recibido_despachos_email: sanitizePlantText(p.recibidoPorEmail || '', { maxLength: 140, allowNewlines: false }),
      recibido_despachos_uid: p.recibidoPorUid || null,
      recibido_despachos_obs: sanitizePlantText(p.recibidoObs || '', { maxLength: 500, allowNewlines: true }),
      metodo_recepcion: sanitizePlantText(p.recibidoMetodo || '', { maxLength: 40, allowNewlines: false }),
      despachado_at: p.despachadoAt || null,
      despachado_por: sanitizePlantText(p.despachadoPor || '', { maxLength: 100, allowNewlines: false }),
      datos_logistica: p.datosLogistica || {},
      items_bulto: Array.isArray(p.items) ? p.items : []
    }));

    const { error } = await supabase
      .from('despachos_logistica')
      .upsert(rows, { onConflict: 'id' });

    if (error) {
      const kind = classifySupabaseError(error);
      const code = String(error.code || '').toUpperCase();
      if (
        kind === 'MISSING_COLUMN' ||
        kind === 'AUTH_RLS' ||
        code === '42703' ||
        code === '42P01' ||
        code === 'PGRST204'
      ) {
        auditTableUnsupported = true;
      }
      return { error };
    }

    return { count: rows.length };
  } catch (err) {
    return { error: err };
  }
};

/**
 * Exportación dinámica a Excel (.xlsx) sin cargar `xlsx` en el bundle inicial.
 */
export const exportDispatchAuditToExcel = async (
  rows = [],
  filePrefix = 'Auditoria_Despachos_CDI'
) => {
  const safeRows = Array.isArray(rows) ? rows : [];
  if (safeRows.length === 0) return false;

  const XLSX = await import('xlsx');
  const exportData = safeRows.map((r) => {
    const log = r.datosLogistica || {};
    return {
      'Tipo Registro': r.origenRegistro === 'HISTORICO_PEDIDO' ? 'Histórico Pedido' : 'Bulto QR',
      Pedido: `#${r.pedidoNum}`,
      Cliente: r.cliente || '',
      'N° Empaque': r.numeroEmpaque || '',
      Remisión: r.codigoRemision || '',
      Bulto: `${r.codigoPaquete} (${r.consecutivo}/${r.totalBultosPedido})`,
      'Código QR Bulto': r.codigoUnicoPedido || '',
      Embalaje: r.tipoEmpaque || '',
      Contenido: r.productosResumen || '',
      Unidades: r.unidadesTotalesBulto || 0,
      Estado:
        r.estadoEfectivo === 'DESPACHADO'
          ? 'Despachado al cliente'
          : r.estadoEfectivo === 'RECIBIDO_DESPACHOS'
          ? 'Recibido en Despachos'
          : 'Pendiente por recibir',
      'Entregado por (Empaque)': r.entregadoPor || r.empacadoPor || '',
      'Fecha Entrega Empaque': formatAuditDateTime(r.entregadoAt || r.empacadoAt),
      'Recibido por (Despachos)': r.recibidoPorNombre || 'Pendiente',
      'Email Receptor': r.recibidoPorEmail || '',
      'Fecha/Hora Recepción Despachos': formatAuditDateTime(r.recibidoAt),
      'Método Recepción': r.recibidoMetodo || '',
      'Novedad / Observación Recepción': r.recibidoObs || '',
      'Despachado por': r.despachadoPor || '',
      'Fecha/Hora Salida Cliente': formatAuditDateTime(r.despachadoAt),
      Transporte: log.empresaTransporte || log.tipoTransporte || '',
      Chofer: log.nombreChofer || '',
      Placa: log.placaMarca || ''
    };
  });

  const ws = XLSX.utils.json_to_sheet(exportData);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Trazabilidad Despachos');
  const stamp = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `${filePrefix}_${stamp}.xlsx`);
  return true;
};

/**
 * Exportación dinámica a PDF oficial sin cargar `jspdf` en el bundle inicial.
 */
export const exportDispatchAuditToPdf = async (
  rows = [],
  subtitle = 'Trazabilidad auditada de recepción y despachos'
) => {
  const safeRows = Array.isArray(rows) ? rows : [];
  if (safeRows.length === 0) return false;

  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'letter' });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  let y = 14;

  const drawHeader = () => {
    doc.setFillColor(30, 41, 59);
    doc.rect(10, 8, pageWidth - 20, 14, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('CDI EXHIBICIONES — HISTORIAL AUDITADO DE RECEPCIÓN Y DESPACHOS', 14, 15.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(`${subtitle} · Generado: ${formatAuditDateTime(new Date().toISOString())}`, 14, 20);
    y = 28;
  };

  const drawColHeaders = () => {
    doc.setFillColor(241, 245, 249);
    doc.rect(10, y - 4, pageWidth - 20, 7, 'F');
    doc.setTextColor(51, 65, 85);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.text('Pedido / Cliente', 12, y);
    doc.text('Bulto / Remisión', 56, y);
    doc.text('Entrega Empaque', 96, y);
    doc.text('Recepción Despachos', 142, y);
    doc.text('Salida Cliente / Transporte', 202, y);
    y += 5;
  };

  drawHeader();
  drawColHeaders();

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);

  for (let i = 0; i < safeRows.length; i++) {
    const r = safeRows[i];
    if (y > pageHeight - 16) {
      doc.addPage();
      drawHeader();
      drawColHeaders();
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
    }

    const log = r.datosLogistica || {};
    const pedLine = `#${r.pedidoNum} · ${String(r.cliente || '').slice(0, 24)}`;
    const bultoLine = `${r.codigoPaquete} (${r.consecutivo}/${r.totalBultosPedido}) · ${r.codigoRemision}`;
    const empaqueLine = `${String(r.entregadoPor || r.empacadoPor || '').slice(0, 20)} (${formatAuditDateTime(r.entregadoAt)})`;
    const recLine = r.recibidoAt
      ? `${String(r.recibidoPorNombre || '').slice(0, 20)} (${formatAuditDateTime(r.recibidoAt)})${r.recibidoObs ? ' · ' + String(r.recibidoObs).slice(0, 20) : ''}`
      : 'Pendiente por recibir';
    const salLine = r.despachadoAt
      ? `${formatAuditDateTime(r.despachadoAt)} · ${String(log.nombreChofer || r.despachadoPor || '').slice(0, 22)}`
      : r.estadoEfectivo === 'RECIBIDO_DESPACHOS'
      ? 'Listo en muelle para salida'
      : 'En tránsito interno';

    doc.setTextColor(15, 23, 42);
    doc.text(pedLine, 12, y);
    doc.text(bultoLine.slice(0, 28), 56, y);
    doc.text(empaqueLine.slice(0, 32), 96, y);
    doc.text(recLine.slice(0, 40), 142, y);
    doc.text(salLine.slice(0, 38), 202, y);

    doc.setDrawColor(226, 232, 240);
    doc.line(10, y + 2, pageWidth - 10, y + 2);
    y += 6;
  }

  const stamp = new Date().toISOString().slice(0, 10);
  doc.save(`Auditoria_Despachos_CDI_${stamp}.pdf`);
  return true;
};

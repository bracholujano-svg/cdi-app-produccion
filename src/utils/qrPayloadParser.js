/**
 * Parser e identificador ligero de códigos QR CDI (SolidWorks, Pistolas USB, Color, Empaque y Despacho).
 * Se mantiene separado de colorQrHelper.jsx para no arrastrar generación de QR/impresión al arranque inicial.
 */

/**
 * Construye el payload web directo y determinístico del Código QR de trazabilidad para planos (SolidWorks):
 * Formato URL pública que abre el Menú Operativo o Recepción de Transferencias automáticamente al escanear:
 * ${origin}/?qr=PLANO&ped=${numero_pedido}&cod=${codigo_producto}&id=${item_id}
 */
export const buildProductBlueprintQrPayload = (product = {}) => {
  const numeroPedido = String(product?.pedidoNum || product?.pedido_num || product?.pedido || 'S/N')
    .replace(/^#/, '')
    .trim()
    .toUpperCase();
  const codigoProducto = String(
    product?.codArticulo || product?.codigo_item || product?.articulo || 'S/C'
  )
    .trim()
    .toUpperCase();
  const rawId = String(product?.master_id || product?.id || '').trim();
  const itemId = rawId
    ? (rawId.includes('-') ? rawId.split('-')[0] : rawId.slice(0, 12)).toUpperCase()
    : `${numeroPedido}-${codigoProducto}`;

  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://cdi-app-produccion.vercel.app';

  return `${origin}/?qr=PLANO&ped=${encodeURIComponent(numeroPedido)}&cod=${encodeURIComponent(codigoProducto)}&id=${encodeURIComponent(itemId)}`;
};

/**
 * Parsea cualquier código QR escaneado (por cámara web o pistola lectora USB),
 * reconociendo URLs directas (?qr=..., ?cdi_doc=1...), códigos de planos SolidWorks
 * y etiquetas impresas en texto plano.
 */
export const parseCdiQRCodePayload = (rawScannedText = '') => {
  const text = String(rawScannedText || '').trim();
  if (!text) return null;

  // 1. Verificar si contiene una URL con parámetros ?qr=...
  try {
    const urlMatch = text.match(/https?:\/\/[^\s]+/i);
    const candidateUrl = urlMatch
      ? urlMatch[0]
      : text.startsWith('?qr=') ||
        text.startsWith('?cdi_doc=') ||
        text.startsWith('/?qr=') ||
        text.startsWith('/?cdi_doc=')
      ? `https://cdi.local/${text.replace(/^\/+/, '')}`
      : null;
    if (candidateUrl) {
      const parsedUrl = new URL(candidateUrl);

      // 1.1 Reconocer enlace directo web público a Documento Oficial (?cdi_doc=1&tipo=...)
      if (parsedUrl.searchParams.get('cdi_doc') === '1') {
        const docTipo = String(parsedUrl.searchParams.get('tipo') || '').toUpperCase();
        if (docTipo === 'EMPAQUE') {
          return {
            type: 'EMPAQUE',
            pedidoNum: (parsedUrl.searchParams.get('ped') || '').replace(/^#/, '').trim().toUpperCase(),
            codigoPaquete: parsedUrl.searchParams.get('pkg') || '',
            bultoNum: Number(parsedUrl.searchParams.get('bulto')) || 1,
            totalBultos: Number(parsedUrl.searchParams.get('total')) || 1,
            numeroEmpaque: parsedUrl.searchParams.get('emp') || '',
            remision: parsedUrl.searchParams.get('rem') || '',
            cliente: parsedUrl.searchParams.get('cli') || '',
            raw: text
          };
        }
        if (docTipo === 'DESPACHO') {
          return {
            type: 'DESPACHO',
            pedidoNum: (parsedUrl.searchParams.get('ped') || '').replace(/^#/, '').trim().toUpperCase(),
            remision: parsedUrl.searchParams.get('rem') || '',
            numeroEmpaque: parsedUrl.searchParams.get('emp') || '',
            cliente: parsedUrl.searchParams.get('cli') || '',
            pieza: parsedUrl.searchParams.get('item') || '',
            cantidad: parsedUrl.searchParams.get('qty') || '',
            placa: parsedUrl.searchParams.get('placa') || '',
            raw: text
          };
        }
      }

      const qrType = String(parsedUrl.searchParams.get('qr') || '').trim().toUpperCase();
      if (qrType === 'COLOR') {
        return {
          type: 'COLOR',
          id: parsedUrl.searchParams.get('id') || '',
          idFicha: parsedUrl.searchParams.get('ficha') || '',
          sistema: parsedUrl.searchParams.get('sys') || '',
          codigo: parsedUrl.searchParams.get('code') || '',
          cliente: parsedUrl.searchParams.get('cli') || '',
          raw: text
        };
      }
      if (qrType === 'EMPAQUE') {
        return {
          type: 'EMPAQUE',
          pedidoNum: (parsedUrl.searchParams.get('ped') || '').replace(/^#/, '').trim().toUpperCase(),
          codigoPaquete: parsedUrl.searchParams.get('pkg') || '',
          bultoNum: Number(parsedUrl.searchParams.get('bulto')) || 1,
          totalBultos: Number(parsedUrl.searchParams.get('total')) || 1,
          cliente: parsedUrl.searchParams.get('cli') || '',
          raw: text
        };
      }
      if (qrType === 'DESPACHO') {
        return {
          type: 'DESPACHO',
          pedidoNum: (parsedUrl.searchParams.get('ped') || '').replace(/^#/, '').trim().toUpperCase(),
          remision: parsedUrl.searchParams.get('rem') || '',
          cliente: parsedUrl.searchParams.get('cli') || '',
          pieza: parsedUrl.searchParams.get('item') || '',
          cantidad: parsedUrl.searchParams.get('qty') || '',
          placa: parsedUrl.searchParams.get('placa') || '',
          raw: text
        };
      }
      if (qrType === 'PLANO' || qrType === 'PLANO_PRODUCTO') {
        return {
          type: 'PLANO_PRODUCTO',
          pedidoNum: (parsedUrl.searchParams.get('ped') || '').replace(/^#/, '').trim().toUpperCase(),
          codArticulo: (parsedUrl.searchParams.get('cod') || '').trim().toUpperCase(),
          itemId: (parsedUrl.searchParams.get('id') || '').trim().toUpperCase(),
          raw: text
        };
      }
    }
  } catch (_) {}

  // 1.5. Reconocer QR Oficial de Plano por Producto (SolidWorks):
  // Formato exacto: CDI|PED:${numero_pedido}|COD:${codigo_producto}|ID:${item_id}
  // También normaliza separadores si una pistola lectora USB en teclado español envía ] o Ñ en lugar de | y :
  const normalizedBlueprintText = text
    .replace(/[\]\}\¦]/g, '|')
    .replace(/[Ññ]/g, ':')
    .trim();
  const blueprintMatch = normalizedBlueprintText.match(
    /^CDI\|PED:([^|]+)\|COD:([^|]+)(?:\|ID:([^|\s]+))?/i
  );
  if (blueprintMatch) {
    return {
      type: 'PLANO_PRODUCTO',
      pedidoNum: String(blueprintMatch[1] || '')
        .replace(/^#/, '')
        .trim()
        .toUpperCase(),
      codArticulo: String(blueprintMatch[2] || '').trim().toUpperCase(),
      itemId: String(blueprintMatch[3] || '').trim().toUpperCase(),
      raw: text
    };
  }

  // 1.6. Soporte tolerante para pistola lectora USB en distribución de teclado español al leer URL de plano (?qr=PLANO)
  const spanishUrlNormalized = text.replace(/Ñ/gi, ':').replace(/['?_]/g, '?');
  if (/qr[^a-z0-9]{0,3}plano(?:_producto)?/i.test(spanishUrlNormalized)) {
    const safeDecode = (val) => {
      try {
        return decodeURIComponent(val);
      } catch (_) {
        return val;
      }
    };
    const pedSpMatch = spanishUrlNormalized.match(/ped[^a-z0-9]{1,3}#?([A-Za-z0-9._%-]+)/i);
    const codSpMatch = spanishUrlNormalized.match(/cod[^a-z0-9]{1,3}([A-Za-z0-9._%-]+)/i);
    const idSpMatch = spanishUrlNormalized.match(/id[^a-z0-9]{1,3}([A-Za-z0-9._%-]+)/i);
    if (pedSpMatch || codSpMatch || idSpMatch) {
      return {
        type: 'PLANO_PRODUCTO',
        pedidoNum: pedSpMatch ? safeDecode(pedSpMatch[1]).replace(/^#/, '').trim().toUpperCase() : '',
        codArticulo: codSpMatch ? safeDecode(codSpMatch[1]).trim().toUpperCase() : '',
        itemId: idSpMatch ? safeDecode(idSpMatch[1]).trim().toUpperCase() : '',
        raw: text
      };
    }
  }

  const upper = text.toUpperCase();

  // 2. Reconocer QR de Laboratorio de Color en texto plano
  if (
    upper.includes('LAB. COLOR') ||
    upper.includes('ID FICHA:') ||
    upper.startsWith('ETP-')
  ) {
    const fichaMatch = text.match(/ID\s*FICHA:\s*([^\n|]+)/i) || text.match(/(ETP-[A-Z0-9-]+)/i);
    const sysMatch = text.match(/SISTEMA:\s*([^|\n]+)/i);
    const codMatch = text.match(/CODIGO:\s*([^\n|]+)/i);
    const cliMatch = text.match(/CLIENTE:\s*([^\n|]+)/i);
    return {
      type: 'COLOR',
      idFicha: fichaMatch ? fichaMatch[1].trim().toUpperCase() : '',
      sistema: sysMatch ? sysMatch[1].trim().toUpperCase() : '',
      codigo: codMatch ? codMatch[1].trim().toUpperCase() : '',
      cliente: cliMatch ? cliMatch[1].trim().toUpperCase() : '',
      raw: text
    };
  }

  // 3. Reconocer QR de Empaque / Bulto en texto plano
  if (
    upper.includes('ETIQUETA DE EMPAQUE') ||
    upper.includes('ORIGEN: EMPAQUE') ||
    upper.includes('DETALLE DE ESTE BULTO') ||
    /^\d{3,8}-B\d{1,3}$/i.test(upper.replace(/^#/, ''))
  ) {
    const shortBulto = upper.replace(/^#/, '').match(/^(\d{3,8})-B(\d{1,3})$/i);
    if (shortBulto) {
      return {
        type: 'EMPAQUE',
        pedidoNum: shortBulto[1].toUpperCase(),
        bultoNum: Number(shortBulto[2]) || 1,
        codigoPaquete: `PAQUETE #${String(shortBulto[2]).padStart(2, '0')}`,
        raw: text
      };
    }

    const pedMatch = text.match(/PEDIDO:\s*#?([A-Za-z0-9-]+)/i);
    const cliMatch = text.match(/CLIENTE:\s*([^\n|]+)/i);
    const consecMatch = text.match(/CONSECUTIVO:\s*([^\n(]+)/i);
    const bultoNumMatch =
      text.match(/Bulto\s+(\d+)\s+de\s+(\d+)/i) || text.match(/#(\d+)/);

    return {
      type: 'EMPAQUE',
      pedidoNum: pedMatch ? pedMatch[1].trim().toUpperCase() : '',
      cliente: cliMatch ? cliMatch[1].trim().toUpperCase() : '',
      codigoPaquete: consecMatch ? consecMatch[1].trim().toUpperCase() : '',
      bultoNum: bultoNumMatch ? Number(bultoNumMatch[1]) || 1 : 1,
      totalBultos: bultoNumMatch && bultoNumMatch[2] ? Number(bultoNumMatch[2]) : undefined,
      raw: text
    };
  }

  // 4. Reconocer QR de Despachos / Remisión en texto plano
  if (
    upper.includes('CDI DESPACHO OFICIAL') ||
    upper.includes('CDI REMISION DESPACHO') ||
    upper.includes('REM:') ||
    upper.startsWith('REM-')
  ) {
    const remMatch = text.match(/REM:\s*([^|\n]+)/i) || text.match(/(REM-[A-Z0-9-]+)/i);
    const opMatch =
      text.match(/OP:\s*#?([^|\n]+)/i) ||
      text.match(/PEDIDO:\s*#?([^|\n]+)/i) ||
      (remMatch ? [null, remMatch[1].replace(/^REM-/i, '')] : null);
    const cliMatch = text.match(/CLIENTE:\s*([^|\n]+)/i);
    const piezaMatch = text.match(/PIEZA:\s*([^|\n]+)/i);
    const placaMatch = text.match(/PLACA:\s*([^|\n]+)/i);

    return {
      type: 'DESPACHO',
      pedidoNum: opMatch && opMatch[1] ? opMatch[1].trim().toUpperCase() : '',
      remision: remMatch && remMatch[1] ? remMatch[1].trim().toUpperCase() : '',
      cliente: cliMatch && cliMatch[1] ? cliMatch[1].trim().toUpperCase() : '',
      pieza: piezaMatch && piezaMatch[1] ? piezaMatch[1].trim().toUpperCase() : '',
      placa: placaMatch && placaMatch[1] ? placaMatch[1].trim().toUpperCase() : '',
      raw: text
    };
  }

  // 5. Fallback inteligente si escanean directamente un número de OP / Pedido (ej. "64077" o "#64077")
  const cleanNum = upper.replace(/^#/, '').trim();
  if (/^\d{4,8}$/.test(cleanNum)) {
    return {
      type: 'DESPACHO',
      pedidoNum: cleanNum,
      remision: `REM-${cleanNum}`,
      raw: text
    };
  }

  return {
    type: 'UNKNOWN',
    raw: text
  };
};

/**
 * Localiza el producto exacto en la lista de órdenes a partir del QR escaneado de un plano (?qr=PLANO o CDI|PED:...),
 * priorizando transferencias pendientes dirigidas al área actual del usuario (`preferredArea`) para automatizar su recepción.
 */
export const findProductByBlueprintQr = (parsed, orders = [], preferredArea = '') => {
  if (!parsed || !Array.isArray(orders) || orders.length === 0) return null;

  const targetPed = String(parsed.pedidoNum || '')
    .replace(/^#/, '')
    .trim()
    .toUpperCase();
  const targetCod = String(parsed.codArticulo || '').trim().toUpperCase();
  const targetId = String(parsed.itemId || '').trim().toUpperCase();
  const prefAreaClean = String(preferredArea || '').trim();
  const isSpecificPrefArea =
    Boolean(prefAreaClean) &&
    prefAreaClean !== 'Administrador / Todos' &&
    prefAreaClean !== 'Todas' &&
    prefAreaClean !== 'GENERAL';

  const candidatesMap = new Map();
  const addCandidate = (o) => {
    if (o && o.id && !candidatesMap.has(o.id)) {
      candidatesMap.set(o.id, o);
    }
  };

  orders.forEach((o) => {
    if (!o) return;
    const oPed = String(o.pedidoNum || '').replace(/^#/, '').trim().toUpperCase();
    const oCod = String(o.codArticulo || o.codigo_item || '').trim().toUpperCase();
    const oId = String(o.id || '').trim().toUpperCase();
    const oMaster = String(o.master_id || '').trim().toUpperCase();

    const idMatches =
      Boolean(targetId) &&
      (oId === targetId ||
        oId.startsWith(targetId) ||
        (oMaster && (oMaster === targetId || oMaster.startsWith(targetId))));

    const pedMatches = !targetPed || oPed === targetPed;
    const pedAndCodMatch =
      Boolean(targetPed) &&
      Boolean(targetCod) &&
      targetCod !== 'S/C' &&
      oPed === targetPed &&
      oCod === targetCod;

    if ((idMatches && pedMatches) || pedAndCodMatch) {
      addCandidate(o);
    }
  });

  if (candidatesMap.size === 0 && targetId) {
    orders.forEach((o) => {
      if (!o) return;
      const oId = String(o.id || '').trim().toUpperCase();
      const oMaster = String(o.master_id || '').trim().toUpperCase();
      if (
        oId === targetId ||
        oId.startsWith(targetId) ||
        (oMaster && (oMaster === targetId || oMaster.startsWith(targetId)))
      ) {
        addCandidate(o);
      }
    });
  }

  const candidates = Array.from(candidatesMap.values());
  if (candidates.length === 0) return null;

  // 1. Transferencia pendiente dirigida al área actual del usuario
  if (isSpecificPrefArea) {
    const pendingForMyArea = candidates.find(
      (c) => String(c.transferenciaPendiente?.haciaArea || '').trim() === prefAreaClean
    );
    if (pendingForMyArea) return pendingForMyArea;
  }

  // 2. Cualquier registro de este producto que tenga transferenciaPendiente activa
  const anyPendingTransfer = candidates.find((c) => Boolean(c.transferenciaPendiente));
  if (anyPendingTransfer) return anyPendingTransfer;

  // 3. Registro operando en el área actual del usuario
  if (isSpecificPrefArea) {
    const inMyArea = candidates.find(
      (c) =>
        String(c.areaActual || '').trim() === prefAreaClean &&
        c.estadoInterno !== 'DESPACHADO'
    );
    if (inMyArea) return inMyArea;

    // 4. Registro rechazado/devuelto al área actual del usuario
    const rejectedInMyArea = candidates.find(
      (c) =>
        String(c.areaActual || '').trim() === prefAreaClean &&
        String(c.estadoInterno || '').toUpperCase().startsWith('RECHAZADO POR')
    );
    if (rejectedInMyArea) return rejectedInMyArea;
  }

  // 5. Registro activo o maestro
  const activeCandidate = candidates.find(
    (c) => c.estadoInterno !== 'DESPACHADO' && !c.isTerminado
  );
  if (activeCandidate) return activeCandidate;

  return candidates.find((c) => !c.master_id) || candidates[0];
};

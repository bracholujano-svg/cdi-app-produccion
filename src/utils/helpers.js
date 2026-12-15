export const safeStorage = {
    get: (key) => { try { return localStorage.getItem(key); } catch(e) { return null; } },
    set: (key, val) => { try { localStorage.setItem(key, val); } catch(e) {} },
    remove: (key) => { try { localStorage.removeItem(key); } catch(e) {} }
};

export const safeSessionStorage = {
    get: (key) => { try { return sessionStorage.getItem(key); } catch(e) { return null; } },
    set: (key, val) => { try { sessionStorage.setItem(key, val); } catch(e) {} },
    remove: (key) => { try { sessionStorage.removeItem(key); } catch(e) {} }
};

export const getLocalYYYYMMDD = (isoString) => {
    if (!isoString) return "";
    try {
        const d = new Date(isoString);
        if (isNaN(d.getTime())) return "";
        return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    } catch(e) { return ""; }
};

export const formatLocalDate = (dateString) => {
    if (!dateString) return "Sin fecha";
    try {
        if (String(dateString).includes("T")) return new Date(dateString).toLocaleDateString();
        return new Date(`${dateString}T12:00:00`).toLocaleDateString();
    } catch(e) { return String(dateString); }
};

export const getDaysLeft = (targetDate) => {
    if (!targetDate || String(targetDate).trim() === '') return null;
    try {
        const today = new Date(); today.setHours(0,0,0,0); 
        let target = String(targetDate).includes('T') ? new Date(targetDate) : new Date(targetDate + 'T12:00:00');
        target.setHours(0,0,0,0);
        if (isNaN(target.getTime()) || target.getFullYear() < 2000) return null;
        return Math.ceil((target - today) / (1000 * 60 * 60 * 24));
    } catch(e) { return null; }
};

/**
 * Normaliza un número de pedido para comparaciones y llaves consistentes entre módulos.
 */
export const normalizePedidoKey = (val) =>
    String(val || '').replace(/^#/, '').trim().toUpperCase();

/**
 * Construye un diccionario unificado `pedidoNum -> alerta` priorizando alertas con
 * fecha de entrega válida (`getDaysLeft(...) !== null`) y descartando registros de empaque.
 */
export const buildAlertsByPedidoMap = (coordinationAlerts = []) => {
    const map = new Map();
    const safeAlerts = Array.isArray(coordinationAlerts) ? coordinationAlerts : [];
    for (let i = 0; i < safeAlerts.length; i++) {
        const a = safeAlerts[i];
        if (!a || typeof a !== 'object' || a.tipoRegistro === 'PACKING_LIST') continue;
        const key = normalizePedidoKey(a.pedidoNum || a.pedido_num);
        if (!key) continue;

        const existing = map.get(key);
        if (!existing) {
            map.set(key, a);
        } else {
            const existingValid = getDaysLeft(existing.fechaEntrega) !== null;
            const incomingValid = getDaysLeft(a.fechaEntrega) !== null;
            if (!existingValid && incomingValid) {
                map.set(key, a);
            }
        }
    }
    return map;
};

/**
 * Obtiene la fecha de entrega efectiva de un ítem cruzando la alerta de coordinación
 * con fallback a `fechaEntregaPrometida` del propio registro.
 */
export const getOrderEffectiveDeliveryDate = (order, alertsByPedidoMap = null) => {
    if (!order || typeof order !== 'object') return null;
    const pKey = normalizePedidoKey(order.pedidoNum);
    const rawEntry = alertsByPedidoMap && pKey ? alertsByPedidoMap.get(pKey) : null;
    const alertDate = typeof rawEntry === 'string' ? rawEntry : rawEntry?.fechaEntrega;
    return alertDate || order.fechaEntregaPrometida || null;
};

/**
 * Predicado único compartido entre Header.jsx y App.jsx para determinar si una orden
 * está atrasada, evitando divergencias entre el badge contador y la lista mostrada.
 */
export const isOrderDelayed = (order, alertsByPedidoMap = null) => {
    if (!order || typeof order !== 'object') return false;
    if (order.estadoInterno === 'DESPACHADO') return false;
    if (order.master_id && ['Ensamble', 'Empaque', 'Despachos'].includes(order.areaActual)) {
        return false;
    }
    const effDate = getOrderEffectiveDeliveryDate(order, alertsByPedidoMap);
    const dLeft = getDaysLeft(effDate);
    return dLeft !== null && dLeft < 0;
};

export const parseNumber = (val) => {
    if (val === null || val === undefined || val === '') return 0;
    if (typeof val === 'number') return val;
    
    let strVal = String(val).trim();
    
    if (strVal.includes(',') && !strVal.includes('.')) {
        strVal = strVal.replace(/,/g, '.');
    } else if (strVal.includes(',') && strVal.includes('.')) {
        const lastComma = strVal.lastIndexOf(',');
        const lastDot = strVal.lastIndexOf('.');
        if (lastComma > lastDot) {
            strVal = strVal.replace(/\./g, '').replace(/,/g, '.');
        } else {
            strVal = strVal.replace(/,/g, '');
        }
    }
    const num = Number(strVal);
    return isNaN(num) ? 0 : num;
};

export const calcAreaTime = (areaKey, orders) => {
    const act = orders.filter(o => o?.areaActual === areaKey && o?.estadoInterno !== 'DESPACHADO');
    if (act.length === 0) return { time: 0, text: 'Sin cola' };
    let totalMs = 0;
    act.forEach(o => {
        let entryMs = Date.now();
        if (o.historial && o.historial.length > 0) {
            const lastH = o.historial[o.historial.length - 1];
            if (lastH && lastH.fecha) entryMs = new Date(lastH.fecha).getTime();
        }
        totalMs += (Date.now() - entryMs);
    });
    const avgMs = totalMs / act.length;
    const d = avgMs / (1000 * 60 * 60 * 24);
    return { time: d, text: d.toFixed(1) + ' Días' };
};

export const generateUUID = () => crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16); });

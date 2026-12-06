import { supabase } from '../supabaseClient';
import { isUnassignedErpBulkImport } from '../hooks/useOrders';
import {
    validateSafeText,
    checkRateLimit,
    recordRateLimitAttempt,
    resetRateLimit,
    formatSafeErrorMessage,
    resolveTrustedUserRole
} from '../utils/security';
import {
    sanitizePostgrestSearchTerm,
    validateLoginCredentials,
    validateRegisterInput
} from '../utils/inputSecurity';
import { matchesFlexibleSearch, normalizeSearchText } from '../utils/searchFilter';

export { isUnassignedErpBulkImport };

export const searchInRibisoft = async (pedidoBusqueda, articuloBusqueda) => {
    return new Promise(async (resolve, reject) => {
        const pTerm = sanitizePostgrestSearchTerm(pedidoBusqueda || "", 60);
        const aTerm = sanitizePostgrestSearchTerm(articuloBusqueda || "", 60);
        if (!pTerm && !aTerm) return reject("INGRESAR PEDIDO O FRAGMENTO DEL ARTÍCULO.");
        if (aTerm && aTerm.length < 2) return reject("INGRESA AL MENOS 2 CARACTERES DEL ARTÍCULO.");

        try {
            const { data: { session } } = await supabase.auth.getSession();
            if (!session?.user) {
                return reject("🔒 SESIÓN EXPIRADA O NO AUTORIZADA. POR FAVOR INICIA SESIÓN.");
            }

            const rl = checkRateLimit('erp_search', session.user.email || 'user', {
                maxAttempts: 25,
                windowMs: 60 * 1000,
                lockoutMs: 30 * 1000
            });
            if (!rl.allowed) return reject(rl.error);
            recordRateLimitAttempt('erp_search', session.user.email || 'user', {
                maxAttempts: 25,
                windowMs: 60 * 1000,
                lockoutMs: 30 * 1000
            });

            const pTokens = normalizeSearchText(pTerm).split(' ').filter(Boolean);
            const aTokens = normalizeSearchText(aTerm).split(' ').filter(Boolean);
            const primaryPToken = pTokens.reduce((best, t) => (t.length > best.length ? t : best), pTerm);
            const primaryAToken = aTokens.reduce((best, t) => (t.length > best.length ? t : best), aTerm);

            let query = supabase.from('ribisoft_pedidos').select('*').limit(150);
            if (primaryPToken) {
                const safeP = sanitizePostgrestSearchTerm(primaryPToken, 40) || pTerm;
                query = query.ilike('PedidoSIN', `%${safeP}%`);
            }
            if (primaryAToken) {
                const safeA = sanitizePostgrestSearchTerm(primaryAToken, 40) || aTerm;
                if (/^\d+$/.test(safeA)) {
                    query = query.ilike('Código Ítem', `%${safeA}%`);
                } else {
                    query = query.or(`"Código Ítem".ilike.%${safeA}%,Descripción.ilike.%${safeA}%`);
                }
            }
            
            const { data, error } = await query;
            if (error) throw error;
            if (data && data.length > 0) {
                const cleanCode = (v) => {
                    if (v === undefined || v === null || String(v).trim() === '') return '';
                    const n = Number(v);
                    if (!Number.isNaN(n) && Number.isFinite(n)) return String(Math.trunc(n)).trim();
                    return String(v).replace(/\.0+$/, '').trim();
                };
                const rawMappedData = data.map(item => ({
                    pedido: cleanCode(item['PedidoSIN'] ?? item['pedido_sin']),
                    articulo: cleanCode(item['codigo_item'] ?? item['Código Ítem']),
                    descripcion: item['Descripción'] ?? item['descripcion'] ?? '',
                    cliente: item['Cliente'] || item['Nombre Proyecto'] || item['nombre_proyecto'] || 'CLIENTE NO REGISTRADO',
                    nombre: item['Descripción'] ?? item['descripcion'] ?? '',
                    proyecto: item['Nombre Proyecto'] ?? item['nombre_proyecto'] ?? '',
                    cantidad: item['Cantidad'] ?? item['cantidad'] ?? 1,
                    dim_1: item['dim_1'] ?? null,
                    dim_2: item['dim_2'] ?? null,
                    dim_3: item['dim_3'] ?? null,
                    acabado_1: item['acabado_1'] ?? null,
                    acabado_2: item['acabado_2'] ?? null,
                    acabado_3: item['acabado_3'] ?? null,
                    caracteristicas: item['caracteristicas'] ?? null,
                    programador: item['programador'] ?? item['Programador'] ?? null,
                    categoria: item['categoria'] ?? null,
                    notas: item['notas'] ?? null,
                    observaciones_erp: item['observaciones_erp'] ?? null
                }));

                const filteredData = rawMappedData.filter((row) => {
                    const okPedido = !pTerm || matchesFlexibleSearch(pTerm, [row.pedido, row.cliente, row.proyecto]);
                    const okArt = !aTerm || matchesFlexibleSearch(aTerm, [row.articulo, row.descripcion, row.nombre, row.categoria]);
                    return okPedido && okArt;
                });

                const finalSource = filteredData.length > 0 ? filteredData : rawMappedData;

                // Deduplicar por (pedido + descripción normalizada) priorizando la fila que SÍ tiene código de artículo
                const dedupMap = new Map();
                for (const row of finalSource) {
                    const normDesc = String(row.descripcion || '').trim().toUpperCase().replace(/\s+/g, ' ');
                    const key = `${row.pedido}__${normDesc || row.articulo}`;
                    const existing = dedupMap.get(key);
                    if (!existing || (!existing.articulo && row.articulo)) {
                        dedupMap.set(key, row);
                    }
                }
                resolve(Array.from(dedupMap.values()));
            }
            else reject("❌ NO SE ENCONTRÓ EL ARTÍCULO O PEDIDO.");
        } catch (error) {
            reject(formatSafeErrorMessage(error, "ERROR DE CONEXIÓN AL CONSULTAR EL PEDIDO."));
        }
    });
};

export const loginEnGoogle = async (usuario, clave) => {
    const credValidation = validateLoginCredentials({ username: usuario, password: clave });
    if (!credValidation.valid) {
        return { success: false, error: credValidation.error.toUpperCase() };
    }
    const cleanEmail = credValidation.email;
    const cleanPass = credValidation.password;

    const rl = checkRateLimit('auth_login', cleanEmail, {
        maxAttempts: 5,
        windowMs: 5 * 60 * 1000,
        lockoutMs: 3 * 60 * 1000
    });
    if (!rl.allowed) {
        return { success: false, error: rl.error.toUpperCase() };
    }

    try {
        const { data, error } = await supabase.auth.signInWithPassword({
            email: cleanEmail,
            password: cleanPass,
        });
        if (error || !data?.user) {
            recordRateLimitAttempt('auth_login', cleanEmail, {
                maxAttempts: 5,
                windowMs: 5 * 60 * 1000,
                lockoutMs: 3 * 60 * 1000
            });
            return { success: false, error: "⚠️ CREDENCIALES INCORRECTAS O USUARIO NO ENCONTRADO." };
        }

        resetRateLimit('auth_login', cleanEmail);
        
        // Autoridad de roles priorizada desde app_metadata inmutable (sin escalación vía user_metadata)
        const trusted = resolveTrustedUserRole(data.user);
        const profile = {
            id: data.user.id,
            email: data.user.email || cleanEmail,
            nombre: trusted.name,
            rol: trusted.area,
            appRoles: trusted.appRoles,
            isAdmin: trusted.isAdmin,
            isPaintSupervisor: trusted.isPaintSupervisor,
            estado: 'Activo'
        };

        return { success: true, result: profile };
    } catch (error) {
        return { success: false, error: "❌ ERROR DE CONEXIÓN AL SERVICIO DE AUTENTICACIÓN." };
    }
};

export const registrarEnGoogle = async (usuario, clave, nombre, area) => {
    const regValidation = validateRegisterInput({
        name: nombre,
        username: usuario,
        password: clave,
        area
    });
    if (!regValidation.valid) {
        return { success: false, error: regValidation.error.toUpperCase() };
    }
    const cleanEmail = regValidation.email;
    const cleanPass = regValidation.password;
    const cleanNombre = regValidation.name;
    const cleanArea = regValidation.area;

    const rl = checkRateLimit('auth_register', cleanEmail, {
        maxAttempts: 3,
        windowMs: 15 * 60 * 1000,
        lockoutMs: 15 * 60 * 1000
    });
    if (!rl.allowed) {
        return { success: false, error: rl.error.toUpperCase() };
    }

    try {
        recordRateLimitAttempt('auth_register', cleanEmail, {
            maxAttempts: 3,
            windowMs: 15 * 60 * 1000,
            lockoutMs: 15 * 60 * 1000
        });
        const { error } = await supabase.auth.signUp({
            email: cleanEmail,
            password: cleanPass,
            options: {
                data: {
                    nombre: cleanNombre,
                    rol: cleanArea
                }
            }
        });
        if (error) {
            return {
                success: false,
                error: "⚠️ NO SE PUDO COMPLETAR EL REGISTRO. VERIFICA LOS DATOS O SI LA CUENTA YA EXISTE."
            };
        }
        return { success: true };
    } catch (error) {
        return { success: false, error: "❌ ERROR DE CONEXIÓN AL REGISTRAR EL USUARIO." };
    }
};

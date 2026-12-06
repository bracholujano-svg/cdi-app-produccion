import React, { useState, useEffect, useMemo } from 'react';
import { X, Clock, MapPin, Activity, Calendar, AlertTriangle, Monitor, Package, PlaneTakeoff, PlaneLanding, Percent, TrendingUp, CheckCircle } from 'lucide-react';
import { getDaysLeft } from '../../utils/helpers';
import { useAppContext } from '../../context/AppContext';
import { AREAS } from '../../utils/constants';
import { WindowControls, MinimizedWindowDock } from '../ui/WindowControls';
import CDILogo from '../ui/CDILogo';

// Reloj aislado para que cada segundo NO re-renderice la tabla entera de pedidos del Monitor TV
const TVLiveClock = React.memo(() => {
    const [currentTime, setCurrentTime] = useState(() => new Date());

    useEffect(() => {
        const timer = setInterval(() => setCurrentTime(new Date()), 1000);
        return () => clearInterval(timer);
    }, []);

    return (
        <div className="text-right flex flex-col items-end whitespace-nowrap">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider">
                {currentTime.toLocaleDateString('es-CO', { weekday: 'short', day: '2-digit', month: 'short' }).replace('.','')}
            </span>
            <span className="text-xl lg:text-2xl font-bold text-slate-900 dark:text-white tracking-tight tabular-nums leading-tight">
                {currentTime.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
            </span>
        </div>
    );
});

const TVMonitorBoard = ({ allOrders = [], coordinationAlerts = [], onClose }) => {
    const { supervisorProfile } = useAppContext();
    
    // Configuración inicial del área
    const initialArea = supervisorProfile?.area && AREAS.includes(supervisorProfile.area) ? supervisorProfile.area : 'Diseño';
    const [selectedArea, setSelectedArea] = useState(initialArea);
    
    // Estado para rotación y ventana
    const [currentPage, setCurrentPage] = useState(0);
    const [isMaximized, setIsMaximized] = useState(true);
    const [isMinimized, setIsMinimized] = useState(false);
    const ITEMS_PER_PAGE = 10; // Ajustable según altura de la pantalla de TV
    const ROTATION_INTERVAL = 5000; // 5 segundos

    // Bloqueo de Scroll Principal (se libera al minimizar para trabajar en el fondo)
    useEffect(() => {
        document.body.style.overflow = isMinimized ? '' : 'hidden';
        return () => {
            document.body.style.overflow = '';
        };
    }, [isMinimized]);

    // Cálculo de Eficiencia y Procesamiento de Pedidos (suspendido si está minimizado)
    const { processedOrders, metrics } = useMemo(() => {
        if (isMinimized) {
            return {
                processedOrders: [],
                metrics: { calidad: 100, entrega: 100, total: 0 }
            };
        }

        const alertsMap = new Map();
        (coordinationAlerts || []).forEach(a => {
            const k = String(a?.pedidoNum || '').trim().toUpperCase();
            if (k && !alertsMap.has(k)) alertsMap.set(k, a);
        });

        let totalEntradas = 0;
        let totalSalidas = 0;
        let totalRechazosHaciaAqui = 0;
        const areaUpper = selectedArea.toUpperCase();

        // Calculamos métricas globales de la sección basándonos en todos los historiales de todos los pedidos
        allOrders.forEach(o => {
            if (!o.historial) return;
            o.historial.forEach(h => {
                const action = h.accion ? h.accion.toUpperCase() : '';
                
                // Entradas a esta área
                if (action.includes(`A ${areaUpper}`) || 
                    action.includes(`EN ${areaUpper}`) || 
                    action.includes(`HACIA ${areaUpper}`)) {
                    
                    if (action.includes('RECHAZO DE')) {
                        totalRechazosHaciaAqui++;
                        totalEntradas++;
                    } else if (action.includes('ENTREGA A') || action.includes('BIFURCACIÓN') || action.includes('INGRESO')) {
                        totalEntradas++;
                    }
                }
            });
            
            const llegoAEstar = o.historial.some(h => h.accion && h.accion.toUpperCase().includes(areaUpper));
            if (llegoAEstar && o.areaActual !== selectedArea) {
                totalSalidas++;
            }
        });

        // Cálculos de Eficiencia
        const eficienciaCalidad = totalEntradas > 0 
            ? Math.round(((totalEntradas - totalRechazosHaciaAqui) / totalEntradas) * 100) 
            : 100;
        
        const eficienciaEntrega = totalEntradas > 0 
            ? Math.round((totalSalidas / totalEntradas) * 100) 
            : 100;

        // Filtrar pedidos actualmente activos en esta sección
        const activeOrders = allOrders.filter(o => o.areaActual === selectedArea && o.estadoGlobal !== 'Entregado');
        const nowMs = Date.now();

        const enrichedOrders = activeOrders.map(o => {
            const alertMatch = alertsMap.get(String(o.pedidoNum || "").trim().toUpperCase());
            const effectiveDate = alertMatch?.fechaEntrega;
            const daysLeft = getDaysLeft(effectiveDate);
            let trafficColor = 'green';
            if (daysLeft !== null) {
                if (daysLeft <= 2) trafficColor = 'red';
                else if (daysLeft >= 3 && daysLeft <= 4) trafficColor = 'yellow';
                else trafficColor = 'green';
            }

            // Encontrar cuándo ingresó a esta área
            let fechaIngreso = null;
            if (o.historial && o.historial.length > 0) {
                const historySorted = [...o.historial].sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
                const lastEntryEvent = historySorted.find(h => {
                    const acc = h.accion?.toUpperCase() || '';
                    return (acc.includes('ENTREGA A') || acc.includes('INGRESO') || acc.includes('BIFURCACIÓN') || acc.includes('RECHAZO DE')) && acc.includes(areaUpper);
                });
                
                if (lastEntryEvent) {
                    fechaIngreso = new Date(lastEntryEvent.fecha);
                } else {
                    fechaIngreso = o.fechaCreacion ? new Date(o.fechaCreacion) : new Date();
                }
            } else {
                fechaIngreso = o.fechaCreacion ? new Date(o.fechaCreacion) : new Date();
            }

            return {
                ...o,
                daysLeft,
                trafficColor,
                fechaIngreso,
                timeInAreaMs: nowMs - fechaIngreso.getTime()
            };
        });

        // Ordenamiento: Rojos primero, luego Amarillos, luego Verdes. Dentro de color, el menor tiempo restante primero.
        enrichedOrders.sort((a, b) => {
            const colorPriority = { 'red': 1, 'yellow': 2, 'green': 3 };
            if (colorPriority[a.trafficColor] !== colorPriority[b.trafficColor]) {
                return colorPriority[a.trafficColor] - colorPriority[b.trafficColor];
            }
            if (a.daysLeft !== null && b.daysLeft !== null) {
                return a.daysLeft - b.daysLeft;
            }
            return 0;
        });

        return { 
            processedOrders: enrichedOrders, 
            metrics: {
                calidad: eficienciaCalidad > 100 ? 100 : eficienciaCalidad,
                entrega: eficienciaEntrega > 100 ? 100 : eficienciaEntrega,
                total: activeOrders.length
            }
        };
    }, [allOrders, selectedArea, coordinationAlerts, isMinimized]);

    // Rotación automática (Paginación) — suspendida cuando está minimizado
    const totalPages = Math.ceil(processedOrders.length / ITEMS_PER_PAGE) || 1;
    
    useEffect(() => {
        if (isMinimized) return;
        if (totalPages <= 1) {
            setCurrentPage(0);
            return;
        }
        
        const rotationTimer = setInterval(() => {
            setCurrentPage(prev => {
                if (prev >= totalPages - 1) return 0;
                return prev + 1;
            });
        }, ROTATION_INTERVAL);
        
        return () => clearInterval(rotationTimer);
    }, [totalPages, processedOrders.length, isMinimized]);

    // Cortar los items de la página actual
    const currentItems = processedOrders.slice(currentPage * ITEMS_PER_PAGE, (currentPage + 1) * ITEMS_PER_PAGE);

    // Formatear tiempo en área
    const formatTimeInArea = (ms) => {
        const diffHours = Math.floor(ms / (1000 * 60 * 60));
        const diffDays = Math.floor(diffHours / 24);
        if (diffDays > 0) return `${diffDays} d ${diffHours % 24} h`;
        if (diffHours > 0) return `${diffHours} h`;
        return `${Math.floor(ms / (1000 * 60))} m`;
    };

    if (isMinimized) {
        return (
            <MinimizedWindowDock
                isMinimized={true}
                title={`Monitor TV • ${selectedArea}`}
                subtitle="Monitor de planta en segundo plano"
                icon={Monitor}
                accentClass="bg-[#1E293B] text-[#D4AF37]"
                onRestore={() => setIsMinimized(false)}
                onClose={onClose}
            />
        );
    }

    return (
        <>
        <div className={`fixed inset-0 bg-slate-900/75 z-[200] flex items-center justify-center animate-in fade-in duration-200 font-sans ${isMaximized ? 'p-0' : 'p-2 md:p-4'}`}>
            <div className={`bg-[#F4F5F7] dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 flex flex-col overflow-hidden border border-slate-200 dark:border-slate-800 ${isMaximized ? 'w-screen h-screen rounded-none' : 'w-[90vw] h-[85vh] rounded-2xl shadow-xl'}`}>
            {/* Cabecera Proporcional del Monitor de Planta (Sin colisiones ni desbordes en 1366px / 1920px) */}
            <header className="bg-white dark:bg-[#111827] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 px-5 py-3 w-full overflow-hidden shrink-0 shadow-xs">
                
                {/* Bloque Izquierdo: Identidad + Área + Selector de Área integrado en flujo */}
                <div className="flex items-center gap-3.5 min-w-0 flex-1">
                    <CDILogo heightClass="h-11 w-auto" className="shrink-0" />
                    <div className="h-8 w-px bg-slate-200 dark:bg-slate-800 hidden sm:block shrink-0" />
                    <div className="min-w-0">
                        <div className="text-[11px] font-semibold tracking-wider text-slate-500 dark:text-slate-400 uppercase flex items-center gap-1.5 whitespace-nowrap">
                            <PlaneTakeoff size={13} className="text-[#2E435B] dark:text-[#D4AF37] shrink-0" />
                            <span>MONITOR DE PLANTA</span>
                        </div>
                        <h2
                            className="text-xl lg:text-2xl font-bold text-slate-900 dark:text-white uppercase tracking-tight whitespace-nowrap truncate"
                            title={selectedArea}
                        >
                            {selectedArea}
                        </h2>
                    </div>

                    {supervisorProfile?.area === 'Administrador / Todos' && (
                        <select 
                            className="shrink-0 w-48 ml-2 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 px-3 py-2 rounded-lg text-xs font-semibold outline-none focus:border-[#2E435B] focus:ring-2 focus:ring-[#D4AF37]/30 cursor-pointer truncate"
                            value={selectedArea}
                            onChange={(e) => { setSelectedArea(e.target.value); setCurrentPage(0); }}
                            title="Cambiar área del Monitor de Planta"
                        >
                            {AREAS.map(a => <option key={a} value={a}>{a}</option>)}
                        </select>
                    )}
                </div>

                {/* Bloque Central: Tarjeta Compacta de KPIs con divide-x, whitespace-nowrap y tabular-nums */}
                <div className="hidden lg:flex items-center divide-x divide-slate-200 dark:divide-slate-800 bg-slate-50 dark:bg-slate-900/80 rounded-xl border border-slate-200 dark:border-slate-800 py-1.5 shrink-0">
                    <div className="px-3.5 xl:px-4 flex flex-col items-center justify-center whitespace-nowrap">
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 font-semibold tracking-wider uppercase flex items-center gap-1">
                            <Package size={12} className="shrink-0" /> En cola
                        </span>
                        <span className="text-base lg:text-xl font-bold tabular-nums text-slate-900 dark:text-white leading-tight mt-0.5">
                            {metrics.total}
                        </span>
                    </div>
                    <div className="px-3.5 xl:px-4 flex flex-col items-center justify-center whitespace-nowrap">
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 font-semibold tracking-wider uppercase flex items-center gap-1">
                            <TrendingUp size={12} className="shrink-0" /> Eficiencia entrega
                        </span>
                        <span className="text-base lg:text-xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 leading-tight mt-0.5">
                            {metrics.entrega}%
                        </span>
                    </div>
                    <div className="px-3.5 xl:px-4 flex flex-col items-center justify-center whitespace-nowrap">
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 font-semibold tracking-wider uppercase flex items-center gap-1">
                            <CheckCircle size={12} className="shrink-0" /> Calidad (sin rechazos)
                        </span>
                        <span className="text-base lg:text-xl font-bold tabular-nums text-[#2E435B] dark:text-[#D4AF37] leading-tight mt-0.5">
                            {metrics.calidad}%
                        </span>
                    </div>
                </div>

                {/* Bloque Derecho: Reloj + Controles de Ventana con shrink-0 (nunca se recortan) */}
                <div className="flex items-center gap-3 lg:gap-4 shrink-0">
                    <TVLiveClock />
                    <div className="shrink-0">
                        <WindowControls
                            isMaximized={isMaximized}
                            onToggleMaximize={() => setIsMaximized(prev => !prev)}
                            onMinimize={() => setIsMinimized(true)}
                            onClose={onClose}
                        />
                    </div>
                </div>
            </header>

            {/* Contenedor desplazable para la tabla entera (Cabecera + Cuerpo) */}
            <div className="flex-1 overflow-x-auto overflow-y-hidden flex flex-col custom-scrollbar">
                <div className="min-w-[1200px] flex flex-col flex-1">
                    {/* Cabecera de Tabla */}
                    <div className="grid grid-cols-[60px_60px_120px_minmax(150px,1fr)_120px_minmax(200px,2fr)_150px_150px_130px] gap-4 px-6 py-4 theme-bg-base theme-text-muted font-black text-sm md:text-base uppercase tracking-widest border-b theme-border shrink-0">
                        <div className="text-center">EST</div>
                        <div className="text-center">#</div>
                        <div>Pedido</div>
                        <div>Cliente</div>
                        <div>Cod / Cant</div>
                        <div>Producto</div>
                        <div>Ingreso Área</div>
                        <div>Tiempo en Sección</div>
                        <div className="text-right">Despacho En</div>
                    </div>

            {/* Lista de Vuelos (Pedidos) */}
            <div className="flex-1 overflow-hidden flex flex-col theme-bg-main">
                {processedOrders.length === 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center opacity-30">
                        <PlaneLanding size="6em" className="mb-4" />
                        <h2 className="text-3xl font-black uppercase tracking-widest">Sección Despejada</h2>
                        <p className="text-xl mt-2">No hay productos en esta área actualmente.</p>
                    </div>
                ) : (
                    <div className="flex-1 flex flex-col relative overflow-hidden">
                        {currentItems.map((o, idx) => {
                            // Colores de Semáforo
                            const isRed = o.trafficColor === 'red';
                            const isYellow = o.trafficColor === 'yellow';
                            const isGreen = o.trafficColor === 'green';

                            let rowBgClass = 'bg-black/5 dark:bg-[var(--color-surface)]/5 hover:bg-black/10 dark:hover:bg-[var(--color-surface)]/10';
                            let textClass = 'theme-text-main';
                            let textColor = '#191c18';
                            
                            if (isRed) {
                                rowBgClass = 'bg-red-500/15 border-l-4 border-l-red-600';
                                textClass = 'text-red-900';
                                textColor = '#7f1d1d';
                            } else if (isYellow) {
                                rowBgClass = 'bg-amber-500/20 border-l-4 border-l-amber-600';
                                textClass = 'text-amber-900';
                                textColor = '#78350f';
                            } else if (isGreen) {
                                rowBgClass = 'bg-emerald-500/15 border-l-4 border-l-emerald-600';
                                textClass = 'text-emerald-900';
                                textColor = '#064e3b';
                            }

                            const globalIndex = currentPage * ITEMS_PER_PAGE + idx + 1;

                            return (
                                <div key={o.id} style={{ color: textColor }} className={`flex-1 grid grid-cols-[60px_60px_120px_minmax(150px,1fr)_120px_minmax(200px,2fr)_150px_150px_130px] gap-4 px-6 border-b theme-border items-center transition-all ${rowBgClass}`}>
                                    {/* Semáforo Visual */}
                                    <div className="flex justify-center items-center">
                                        <div className={`w-6 h-6 md:w-8 md:h-8 rounded-full shadow-sm flex items-center justify-center
                                            ${isRed ? 'bg-red-500' : 
                                              isYellow ? 'bg-yellow-500' : 
                                              'bg-emerald-500'}
                                        `}>
                                            <div className="w-2 h-2 theme-bg-card/50 rounded-full absolute top-1 md:top-2 left-1 md:left-2"></div>
                                        </div>
                                    </div>

                                    {/* Numeración */}
                                    <div className="flex justify-center items-center">
                                        <span style={{ color: textColor }} className="text-lg md:text-xl font-black tabular-nums">
                                            {globalIndex}
                                        </span>
                                    </div>
                                    
                                    {/* Pedido */}
                                    <div style={{ color: textColor }} className="font-mono font-bold text-lg md:text-xl tabular-nums tracking-tighter">
                                        #{o.pedidoNum}
                                    </div>
                                    
                                    {/* Cliente */}
                                    <div style={{ color: textColor }} className="font-bold text-base lg:text-lg uppercase truncate">
                                        {o.cliente}
                                    </div>
                                    
                                    {/* Codigo y Cantidad */}
                                    <div className="flex flex-col" style={{ color: textColor }}>
                                        <span style={{ color: textColor }} className="text-sm md:text-base lg:text-lg font-mono font-bold">{o.codArticulo}</span>
                                        <span style={{ color: textColor }} className="text-base lg:text-lg font-black">Ctd: {o.cantidad}</span>
                                    </div>
                                    
                                    {/* Producto */}
                                    <div style={{ color: textColor }} className="font-black text-base lg:text-lg uppercase truncate">
                                        {o.nombre}
                                    </div>

                                    {/* Ingreso a la sección */}
                                    <div className="flex flex-col" style={{ color: textColor }}>
                                        <span style={{ color: textColor }} className="text-sm md:text-base font-black">
                                            {o.fechaIngreso.toLocaleDateString('es-CO', { day: '2-digit', month: 'short' })}
                                        </span>
                                        <span style={{ color: textColor }} className="text-sm md:text-base font-bold uppercase">
                                            {o.fechaIngreso.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}
                                        </span>
                                    </div>

                                    {/* Tiempo en el área */}
                                    <div style={{ color: textColor }} className="font-black text-xl lg:text-2xl px-2 whitespace-nowrap tabular-nums">
                                        {formatTimeInArea(o.timeInAreaMs)}
                                    </div>

                                    {/* Días restantes (Global) */}
                                    <div className="text-right flex justify-end">
                                        <div className={`px-3 py-1 md:py-2 rounded-xl font-black text-sm md:text-lg uppercase whitespace-nowrap text-center
                                            ${isRed ? 'bg-red-500 text-white shadow-md' : 
                                              isYellow ? 'bg-yellow-500/20 text-yellow-600 dark:text-yellow-400 border border-yellow-500/50' : 
                                              'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30'}
                                        `}>
                                            {o.daysLeft !== null ? (
                                                o.daysLeft < 0 ? `Vencido ${Math.abs(o.daysLeft)}d` :
                                                o.daysLeft === 0 ? 'HOY' :
                                                `${o.daysLeft} días`
                                            ) : 'S/F'}
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                        
                        {/* Rellenar con filas vacías para mantener la simetría */}
                        {Array.from({ length: ITEMS_PER_PAGE - currentItems.length }).map((_, idx) => (
                            <div key={`empty-${idx}`} className="flex-1 grid grid-cols-[60px_60px_120px_minmax(150px,1fr)_120px_minmax(200px,2fr)_150px_150px_130px] gap-4 px-6 border-b theme-border bg-black/5 dark:bg-[var(--color-surface)]/5 opacity-50">
                                {/* Las celdas vacías mantienen la estructura del grid pero sin contenido */}
                                <div></div><div></div><div></div><div></div><div></div><div></div><div></div><div></div><div></div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
            </div>
            </div>

            {/* Paginación / Footer */}
            {totalPages > 1 && (
                <div className="theme-bg-card p-2 flex justify-center items-center gap-2 border-t theme-border shrink-0">
                    {Array.from({ length: totalPages }).map((_, i) => (
                        <div key={i} className={`h-2 rounded-full transition-all duration-500 ${i === currentPage ? 'w-12 bg-[var(--color-primary)]' : 'w-3 bg-black/20 dark:bg-[var(--color-surface)]/20'}`}></div>
                    ))}
                    <span className="absolute right-4 text-sm font-black theme-text-muted uppercase tracking-widest">
                        Página {currentPage + 1} de {totalPages}
                    </span>
                </div>
            )}
            </div>
        </div>
        </>
    );
};

export default TVMonitorBoard;

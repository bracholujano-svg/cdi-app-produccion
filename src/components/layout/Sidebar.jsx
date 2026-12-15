import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { Menu, Map, X, BarChart2, ShieldCheck, Megaphone, Plus, FlaskConical, FileText, LogOut, Monitor, Activity, Palette, AlertCircle, Package, QrCode, ChevronRight, Check, Truck } from 'lucide-react';
import { useAppContext } from '../../context/AppContext';
import { safeSessionStorage } from '../../utils/helpers';
import { supabase, purgeBrowserAuthArtifacts } from '../../supabaseClient';
import CDILogo from '../ui/CDILogo';
import { buildDispatchPackagesDataset } from '../../utils/dispatchAuditHelper';

const THEME_OPTIONS = [
  { id: 'zafiro', label: 'Corporativo CDI', desc: 'Pizarra & Dorado', swatch: '#1E293B' },
  { id: 'santuario', label: 'Santuario', desc: 'Verde Salvia', swatch: '#55624d' },
  { id: 'autoridad', label: 'Autoridad', desc: 'Alto Contraste', swatch: '#0f172a' },
  { id: 'fluidez', label: 'Fluidez', desc: 'Esmeralda Técnico', swatch: '#006d32' },
  { id: 'cine', label: 'Cine', desc: 'Carmesí Intenso', swatch: '#c41a45' }
];

const Sidebar = () => {
  const {
    supervisorProfile,
    isSidebarOpen, setIsSidebarOpen,
    setShowDashboardModal,
    setShowQualityModal,
    setShowTVMonitor,
    setShowCoordinationModal,
    setShowAddModal,
    setSearchResults,
    setShowSearchSelector,
    setDuplicateError,
    setShowRecetarioModal,
    setShowEtpSupervisorModal,
    setShowReportConfigModal,
    setShowDossierModal,
    setShowPlantPlannerModal,
    setShowPackingListsModal,
    setShowDispatchReceptionModal,
    setScannedQrTarget,
    packingLists,
    orders,
    setShowQRScannerModal,
    setSupervisorProfile,
    setAreaFilter,
    appTheme, setAppTheme
  } = useAppContext();

  const [isThemeOpen, setIsThemeOpen] = useState(false);
  const [flyoutCoords, setFlyoutCoords] = useState({ top: 180, left: 280, isMobile: false });
  const [pendingEtpCount, setPendingEtpCount] = useState(0);

  const sidebarRef = useRef(null);
  const themeBtnRef = useRef(null);
  const themeFlyoutRef = useRef(null);

  useEffect(() => {
    if (supervisorProfile?.area?.toUpperCase().includes('ADMIN') || supervisorProfile?.area?.toUpperCase().includes('SUPERVISOR')) {
      let isMounted = true;
      const fetchPending = async () => {
        if (!isMounted || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
        try {
          const { count } = await supabase.from('colores_aprobados')
            .select('*', { count: 'exact', head: true })
            .eq('estado_aprobacion', 'pendiente_revision');
          if (isMounted) setPendingEtpCount(count || 0);
        } catch (e) {}
      };
      fetchPending();
      let channel = null;

      const cleanupFormulasChannel = () => {
        if (channel) {
          supabase.removeChannel(channel);
          channel = null;
        }
      };

      const setupFormulasChannel = () => {
        if (!isMounted || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
        cleanupFormulasChannel();
        channel = supabase.channel('formulas_changes')
          .on('postgres_changes', { event: '*', schema: 'public', table: 'colores_aprobados' }, fetchPending)
          .subscribe();
      };

      setupFormulasChannel();

      const handleOnline = () => {
        setupFormulasChannel();
        fetchPending();
      };
      const handleOffline = () => {
        cleanupFormulasChannel();
      };
      const handlePageShow = (event) => {
        if (event?.persisted) {
          setupFormulasChannel();
          fetchPending();
        }
      };
      const handlePageHide = (event) => {
        if (event?.persisted) {
          cleanupFormulasChannel();
        }
      };

      if (typeof window !== 'undefined') {
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        window.addEventListener('pageshow', handlePageShow);
        window.addEventListener('pagehide', handlePageHide);
      }

      return () => {
        isMounted = false;
        cleanupFormulasChannel();
        if (typeof window !== 'undefined') {
          window.removeEventListener('online', handleOnline);
          window.removeEventListener('offline', handleOffline);
          window.removeEventListener('pageshow', handlePageShow);
          window.removeEventListener('pagehide', handlePageHide);
        }
      };
    }
  }, [supervisorProfile]);

  const computeFlyoutPosition = useCallback(() => {
    if (typeof window === 'undefined') return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const isMobile = vw < 640;

    if (isMobile) {
      setFlyoutCoords({ top: 0, left: 0, isMobile: true });
      return;
    }

    const sidebarRect = sidebarRef.current?.getBoundingClientRect();
    const btnRect = themeBtnRef.current?.getBoundingClientRect();
    const sidebarRight = sidebarRect ? sidebarRect.right : 272;
    const flyoutHeight = 264;
    const bottomDockClearance = 84; // Respetar dock inferior de ventanas minimizadas (z-[70])
    const rawTop = btnRect ? btnRect.top - 48 : vh - flyoutHeight - bottomDockClearance;
    const clampedTop = Math.max(16, Math.min(rawTop, vh - flyoutHeight - bottomDockClearance));

    setFlyoutCoords({
      top: clampedTop,
      left: Math.round(sidebarRight + 8),
      isMobile: false
    });
  }, []);

  const handleToggleThemeFlyout = () => {
    if (!isThemeOpen) {
      computeFlyoutPosition();
      setIsThemeOpen(true);
    } else {
      setIsThemeOpen(false);
    }
  };

  useEffect(() => {
    if (!isSidebarOpen) {
      setIsThemeOpen(false);
    }
  }, [isSidebarOpen]);

  useEffect(() => {
    if (!isThemeOpen) return;

    const handleClickOutside = (event) => {
      const clickedBtn = themeBtnRef.current && themeBtnRef.current.contains(event.target);
      const clickedFlyout = themeFlyoutRef.current && themeFlyoutRef.current.contains(event.target);
      if (!clickedBtn && !clickedFlyout) {
        setIsThemeOpen(false);
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setIsThemeOpen(false);
      }
    };

    const handleResize = () => {
      computeFlyoutPosition();
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [isThemeOpen, computeFlyoutPosition]);

  const changeTheme = (t) => {
    setAppTheme(t);
    document.documentElement.setAttribute('data-theme', t);
    localStorage.setItem('app-theme', t);
    setIsThemeOpen(false);
  };

  const handleLogout = async () => { 
    await supabase.auth.signOut().catch(() => {});
    setSupervisorProfile(null); 
    purgeBrowserAuthArtifacts();
    setAreaFilter('Todas'); 
  };

  const isSupervisorOrAdmin =
    supervisorProfile?.area?.toUpperCase().includes('ADMIN') ||
    supervisorProfile?.area?.toUpperCase().includes('SUPERVISOR');

  const pendingDispatchReceptionCount = useMemo(() => {
    return buildDispatchPackagesDataset(packingLists, orders).kpis.pendingCount;
  }, [packingLists, orders]);

  const navItemClass =
    'w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/80 hover:text-[#1E293B] dark:hover:text-white transition-colors group cursor-pointer';
  const iconBoxClass =
    'w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80 flex items-center justify-center text-slate-600 dark:text-slate-300 group-hover:bg-[#1E293B] group-hover:text-white group-hover:border-[#1E293B] transition-colors shrink-0';

  return (
    <>
      {/* ZONA INVISIBLE DE HOVER EN EL BORDE IZQUIERDO */}
      <div
        onMouseEnter={() => setIsSidebarOpen(true)}
        className="fixed left-0 top-0 w-4 h-full z-[55] bg-transparent hidden md:block"
      />

      {/* BACKDROP UNIFORME DEL SIDEBAR */}
      {isSidebarOpen && (
        <div
          className="fixed inset-0 bg-slate-900/75 z-[70] transition-opacity"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}

      {/* DRAWER LATERAL CORPORATIVO (w-[272px]) */}
      <aside
        ref={sidebarRef}
        onMouseLeave={() => {
          if (!isThemeOpen) {
            setIsSidebarOpen(false);
          }
        }}
        className={`fixed top-0 left-0 h-full w-[272px] bg-white dark:bg-[#111827] z-[80] border-r border-[#E2E8F0] dark:border-[#1E293B] shadow-2xl transform transition-transform duration-300 ease-in-out flex flex-col overflow-hidden ${
          isSidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* CABECERA CORPORATIVA OSCURA CON ESCUDO DORADO PROTAGONISTA (SIN TRUNCADO) */}
        <div className="bg-[#1E293B] px-3.5 py-4 border-b border-[#D4AF37]/30 flex items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/cdi-logo.png"
              alt="CDI Exhibiciones"
              width="256"
              height="212"
              className="h-12 w-auto object-contain drop-shadow-md shrink-0"
            />
            <div className="min-w-0">
              <div className="text-sm font-bold tracking-tight text-white leading-tight whitespace-nowrap">
                CDI EXHIBICIONES
              </div>
              <div className="text-xs font-medium text-slate-300 mt-0.5 whitespace-nowrap">
                Control de Planta
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsSidebarOpen(false)}
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
            title="Cerrar menú"
          >
            <X size={18} />
          </button>
        </div>

        {/* LISTA DE NAVEGACIÓN VERTICAL LIMPIA */}
        <nav className="flex-1 overflow-y-auto custom-scrollbar px-3 py-3 space-y-4">
          {/* SECCIÓN 1: OPERACIÓN Y PLANTA */}
          <div className="space-y-1">
            <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
              Operación de Planta
            </div>

            <button
              type="button"
              onClick={() => {
                setIsSidebarOpen(false);
                setShowAddModal(true);
                setSearchResults([]);
                setShowSearchSelector(false);
                setDuplicateError('');
              }}
              className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg text-sm font-semibold bg-[#1E293B] hover:bg-[#0F172A] text-white shadow-xs border-l-[3px] border-[#D4AF37] transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center text-[#D4AF37] shrink-0">
                  <Plus size={18} strokeWidth={2.4} />
                </span>
                <span className="truncate">Nuevo Pedido</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsSidebarOpen(false);
                setShowQRScannerModal(true);
              }}
              className={navItemClass}
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className={iconBoxClass}>
                  <QrCode size={17} />
                </span>
                <span className="truncate">Lector QR</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsSidebarOpen(false);
                setShowPlantPlannerModal(true);
              }}
              className={navItemClass}
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className={iconBoxClass}>
                  <Map size={17} />
                </span>
                <span className="truncate">Planificador</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsSidebarOpen(false);
                setShowPackingListsModal(true);
              }}
              className={navItemClass}
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className={iconBoxClass}>
                  <Package size={17} />
                </span>
                <span className="truncate">Listas de Empaque</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsSidebarOpen(false);
                setShowDispatchReceptionModal(true);
              }}
              className={navItemClass}
              title="Abrir Mesa de Recepción Auditada de Bultos en Despachos"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className={iconBoxClass}>
                  <Truck size={17} />
                </span>
                <span className="text-[13px] leading-snug text-left">
                  Despachos y Recepción de Bultos
                </span>
              </span>
              {pendingDispatchReceptionCount > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold tabular-nums bg-[#FFFBEB] text-[#92400E] border border-[#FDE68A] dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60 shrink-0">
                  {pendingDispatchReceptionCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setIsSidebarOpen(false);
                setScannedQrTarget({
                  type: 'EMPAQUE',
                  autoStartCamera: true,
                  triggerSource: 'GLOBAL_SCAN'
                });
                setShowDispatchReceptionModal(true);
              }}
              className={navItemClass}
              title="Abrir cámara para escanear QR de paquete de Empaque en Despachos"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className={iconBoxClass}>
                  <QrCode size={17} />
                </span>
                <span className="truncate">Escanear QR Paquete</span>
              </span>
              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">
                Cámara
              </span>
            </button>
          </div>

          {/* SECCIÓN 2: CALIDAD Y COLORIMETRÍA */}
          <div className="space-y-1 pt-2 border-t border-slate-100 dark:border-slate-800/80">
            <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
              Calidad y Laboratorio
            </div>

            <button
              type="button"
              onClick={() => {
                setIsSidebarOpen(false);
                setShowQualityModal(true);
              }}
              className={navItemClass}
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className={iconBoxClass}>
                  <ShieldCheck size={17} />
                </span>
                <span className="truncate">Calidad (QC)</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsSidebarOpen(false);
                setShowRecetarioModal(true);
              }}
              className={navItemClass}
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className={iconBoxClass}>
                  <FlaskConical size={17} />
                </span>
                <span className="truncate">SC Color</span>
              </span>
              {pendingEtpCount > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold tabular-nums bg-[#FFFBEB] text-[#92400E] border border-[#FDE68A] dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60 shrink-0">
                  {pendingEtpCount}
                </span>
              )}
            </button>

            {isSupervisorOrAdmin && (
              <button
                type="button"
                onClick={() => {
                  setIsSidebarOpen(false);
                  setShowEtpSupervisorModal(true);
                }}
                className={navItemClass}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <span className={iconBoxClass}>
                    <AlertCircle size={17} />
                  </span>
                  <span className="truncate">Auditoría ETP</span>
                </span>
                {pendingEtpCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-bold tabular-nums bg-[#FEF2F2] text-[#991B1B] border border-[#FECACA] dark:bg-red-950/60 dark:text-red-300 dark:border-red-800/60 shrink-0">
                    {pendingEtpCount}
                  </span>
                )}
              </button>
            )}
          </div>

          {/* SECCIÓN 3: MONITOREO Y REPORTES */}
          <div className="space-y-1 pt-2 border-t border-slate-100 dark:border-slate-800/80">
            <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
              Monitoreo y Reportes
            </div>

            <button
              type="button"
              onClick={() => {
                setIsSidebarOpen(false);
                setShowTVMonitor(true);
              }}
              className={navItemClass}
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className={iconBoxClass}>
                  <Monitor size={17} />
                </span>
                <span className="truncate">Monitor TV</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsSidebarOpen(false);
                setShowDossierModal(true);
              }}
              className={navItemClass}
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className={iconBoxClass}>
                  <Activity size={17} />
                </span>
                <span className="truncate">Dossier</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsSidebarOpen(false);
                setShowReportConfigModal(true);
              }}
              className={navItemClass}
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className={iconBoxClass}>
                  <FileText size={17} />
                </span>
                <span className="truncate">Reportes de Turno</span>
              </span>
            </button>

            {/* BOTÓN DE APARIENCIA / TEMA (ABRE SUBMENÚ FLOTANTE A LA DERECHA) */}
            <div>
              <button
                ref={themeBtnRef}
                type="button"
                onClick={handleToggleThemeFlyout}
                aria-expanded={isThemeOpen}
                className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors group cursor-pointer ${
                  isThemeOpen
                    ? 'bg-slate-100 dark:bg-slate-800 text-[#1E293B] dark:text-white font-semibold'
                    : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/80 hover:text-[#1E293B] dark:hover:text-white'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <span
                    className={`w-8 h-8 rounded-lg border flex items-center justify-center transition-colors shrink-0 ${
                      isThemeOpen
                        ? 'bg-[#1E293B] text-[#D4AF37] border-[#1E293B]'
                        : 'bg-slate-100 dark:bg-slate-800 border-slate-200/80 dark:border-slate-700/80 text-slate-600 dark:text-slate-300 group-hover:bg-[#1E293B] group-hover:text-white group-hover:border-[#1E293B]'
                    }`}
                  >
                    <Palette size={17} />
                  </span>
                  <span className="truncate">Apariencia / Tema</span>
                </span>
                <ChevronRight
                  size={16}
                  className={`transition-transform duration-200 shrink-0 ${
                    isThemeOpen
                      ? 'translate-x-0.5 text-[#1E293B] dark:text-[#D4AF37]'
                      : 'text-slate-400 group-hover:text-slate-600 dark:group-hover:text-slate-200'
                  }`}
                />
              </button>
            </div>
          </div>
        </nav>

        {/* PIE DEL DRAWER: PERFIL + CERRAR SESIÓN */}
        <div className="p-3 border-t border-[#E2E8F0] dark:border-[#1E293B] bg-[#F4F5F7]/70 dark:bg-[#0B1120]/70 shrink-0 space-y-2">
          {supervisorProfile?.name && (
            <div className="px-2 py-1">
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
                {supervisorProfile.name}
              </div>
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                {supervisorProfile.area}
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-3.5 py-2 rounded-lg text-sm font-semibold text-[#991B1B] dark:text-red-400 hover:bg-[#FEF2F2] dark:hover:bg-red-950/40 border border-transparent hover:border-[#FECACA] dark:hover:border-red-800/50 transition-colors cursor-pointer"
          >
            <LogOut size={17} className="shrink-0" />
            <span>Cerrar Sesión</span>
          </button>
        </div>
      </aside>

      {/* FLYOUT POPOVER FLOTANTE HACIA LA DERECHA DEL SIDEBAR (O SHEET COMPACTO EN MÓVIL < 640px) */}
      {isSidebarOpen && isThemeOpen && (
        <div
          ref={themeFlyoutRef}
          style={
            flyoutCoords.isMobile
              ? undefined
              : {
                  top: `${flyoutCoords.top}px`,
                  left: `${flyoutCoords.left}px`
                }
          }
          className={`fixed z-[95] bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 ${
            flyoutCoords.isMobile
              ? 'left-4 right-4 bottom-20 max-w-xs mx-auto'
              : 'w-56'
          }`}
        >
          <div className="px-3.5 py-2.5 bg-[#1E293B] text-white border-b border-[#D4AF37]/30 flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-white flex items-center gap-1.5">
              <Palette size={13} className="text-[#D4AF37]" />
              Apariencia / Tema
            </span>
            <button
              type="button"
              onClick={() => setIsThemeOpen(false)}
              className="p-0.5 rounded text-slate-300 hover:text-white cursor-pointer"
              title="Cerrar selector de tema"
            >
              <X size={14} />
            </button>
          </div>
          <div className="p-1.5 space-y-1 bg-white dark:bg-[#111827]">
            {THEME_OPTIONS.map((t) => {
              const isActive = (appTheme || 'zafiro') === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => changeTheme(t.id)}
                  className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-slate-100 dark:bg-slate-800 text-[#1E293B] dark:text-white font-bold'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60 font-medium'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-3.5 h-3.5 rounded-full border border-black/20 dark:border-white/20 shrink-0 shadow-2xs"
                      style={{ backgroundColor: t.swatch }}
                    />
                    <span className="truncate text-left">
                      <span className="block leading-tight">{t.label}</span>
                      <span className="block text-[10px] text-slate-400 dark:text-slate-500 font-normal">
                        {t.desc}
                      </span>
                    </span>
                  </span>
                  {isActive && (
                    <Check size={14} className="text-[#1E293B] dark:text-[#D4AF37] shrink-0" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
};

export default React.memo(Sidebar);

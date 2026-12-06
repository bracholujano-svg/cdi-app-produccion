import React, { useState, useEffect, useMemo, useRef } from 'react';
import CreatableSelect from 'react-select/creatable';
import localforage from 'localforage';
import { Html5QrcodeScanner } from 'html5-qrcode';
import {
  Search,
  Plus,
  Save,
  Camera,
  AlertTriangle,
  FlaskConical,
  X,
  CheckCircle2,
  Palette,
  ChevronRight,
  ArrowLeft,
  Printer,
  ShieldCheck,
  Edit3,
  Trash2,
  Lock,
  Sliders,
  Maximize2,
  Beaker,
  Eye,
  FileText
} from 'lucide-react';
import { supabase } from '../supabaseClient';
import EtpCopilotForm from './forms/EtpCopilotForm';
import OperarioPasoDos from './forms/OperarioPasoDos';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { matchesFlexibleSearch, normalizeSearchText } from '../utils/searchFilter';
import { verifySupervisorCredentials, formatSafeErrorMessage, validateSafeText } from '../utils/security';
import {
  sanitizePostgrestSearchTerm,
  validatePlantSubmissionText,
  sanitizeColorEtpPayload
} from '../utils/inputSecurity';
import {
  ColorQRCodeSVG,
  LABEL_PAGE_PRESETS,
  buildColorQRPayload,
  buildTechnicalSheetId,
  compressSpectroImage,
  resolvePrintDimensions,
  printColorSampleBackLabel,
  printFullTechnicalSheetA4
} from '../utils/colorQrHelper';

const PRINT_PREFS_STORAGE_KEY = 'cdi_sc_color_print_prefs_v3';

// Proyección ligera para listados/catálogo de SC Color (PROHIBIDO traer imagen_muestra Base64 en listas)
const COLOR_CATALOG_LIGHT_COLS =
  'id, sistema_color, codigo_objetivo, color_hexadecimal, estado_aprobacion, created_at, ' +
  'proc_cliente:procedimiento_preparacion->>cliente, ' +
  'proc_nombre:procedimiento_preparacion->>nombre_color, ' +
  'proc_codigo:procedimiento_preparacion->>codigo_color, ' +
  'proc_acabado:procedimiento_preparacion->>acabado_produccion, ' +
  'proc_es_ensayo:procedimiento_preparacion->>es_ensayo, ' +
  'proc_id_ficha:procedimiento_preparacion->>id_ficha_tecnica';
const COLOR_CATALOG_FALLBACK_COLS =
  'id, sistema_color, codigo_objetivo, color_hexadecimal, estado_aprobacion, created_at';
const RECETA_DETALLE_COLS = 'id, id_color, id_referencia_ppg, nombre_base, porcentaje_final';

const normalizeLightCatalogRow = (row) => {
  if (!row) return row;
  const existingProc =
    row.procedimiento_preparacion && typeof row.procedimiento_preparacion === 'object'
      ? row.procedimiento_preparacion
      : {};
  return {
    ...row,
    _isLightCatalogRow: true,
    procedimiento_preparacion: {
      ...existingProc,
      cliente: row.proc_cliente ?? existingProc.cliente ?? '',
      nombre_color: row.proc_nombre ?? existingProc.nombre_color ?? '',
      codigo_color: row.proc_codigo ?? existingProc.codigo_color ?? '',
      acabado_produccion: row.proc_acabado ?? existingProc.acabado_produccion ?? '',
      es_ensayo:
        row.proc_es_ensayo === true ||
        row.proc_es_ensayo === 'true' ||
        Boolean(existingProc.es_ensayo),
      id_ficha_tecnica: row.proc_id_ficha ?? existingProc.id_ficha_tecnica ?? ''
    }
  };
};

const esInsumoExcluidoCarpinteriaOFerreteria = (combined) =>
  /\b(MADECOR|MDF|TRIPLEX|TABLEX|AGLOMERADO|MELAMINA|TAPACANTO|FORMICA|FÓRMICA|CORIAN|BISAGRA|TORNILLO|RIEL|PERNO|TUERCA|HERRAJE|CERRADURA|MANIJA|BROCA|DISCO DE CORTE|COLD ROLLED|PLATINA|VARILLA|SOLDADURA|VIDRIO)\b/.test(
    combined
  );

/**
 * Valida si un ítem del inventario pertenece a la línea de
 * pinturas, pastas, tintas, bases, tonos o recubrimientos, excluyendo carpintería, maderas o ferretería general.
 */
export const esInsumoPinturaOPasta = (item) => {
  if (!item) return false;

  const codigo = String(
    item.id_referencia ||
      item.idreferencia ||
      item.codigo ||
      item['Id Referencia'] ||
      ''
  ).toUpperCase().trim();

  const descripcion = String(
    item.descripcion ||
      item.referencia ||
      item['Descripcion'] ||
      item['Referencia'] ||
      item.nombre ||
      ''
  ).toUpperCase().trim();

  const categoria = String(
    item.grupo ||
      item.subgrupo ||
      item.linea ||
      item.categoria ||
      item['Grupo'] ||
      item['Subgrupo'] ||
      item['Linea'] ||
      ''
  ).toUpperCase().trim();

  const combined = `${codigo} ${descripcion} ${categoria}`;

  // 1. Exclusión obligatoria: artículos de madera, tableros, ferretería o metalmecánica general
  if (esInsumoExcluidoCarpinteriaOFerreteria(combined)) {
    return false;
  }

  // 2. Inclusión por códigos característicos de pinturas, bases y pastas PPG / poliuretano / tintas
  if (
    /^(POL|ECO|PINT|TINT|COL|BASE|CAT|PPU|PXP|BAR|LAC|ESM|DIS|THI|FON|SEL|PRL|D[789]\d|T\d{2}|P\d{2})[-_ ]?/i.test(codigo) ||
    /\b(840|915|880)\b/.test(combined)
  ) {
    return true;
  }

  // 3. Inclusión amplia por familias de pintura, solventes, marcas y nombres de pigmentos/colores
  const patronPintura =
    /\b(PINTURA|PINTURAS|PASTA|PASTAS|TINTA|TINTAS|TINTE|TINTES|BASE|BASES|POLIURETANO|POL|ESMALTE|ESMALTES|LACA|LACAS|BARNIZ|BARNICES|SELLADOR|SELLADORES|CATALIZADOR|CATALIZADORES|ENDURECEDOR|THINNER|DISOLVENTE|SOLVENTE|AJUSTADOR|RETARDADOR|FONDO|PRIMER|IMPRIMANTE|APAREJO|ACRILICO|ACRÍLICO|MASILLA|ENTONADOR|ENTONADORES|ENTONAR|PIGMENTO|PIGMENTOS|RECUBRIMIENTO|RECUBRIMIENTOS|PPG|DELTRON|SELEMIX|ENVIROBASE|VALRESA|PINTUCO|SHERWIN|MILESI|ILVA|RENNER|SAPOLIN|COLORANTE|COLORANTES|EPOXICO|EPÓXICO|ELECTROSTATICA|ELECTROSTÁTICA|MATEANTE|RESINA|AMARILLO|ROJO|AZUL|VERDE|BLANCO|NEGRO|NARANJA|VIOLETA|MAGENTA|CIAN|OCRE|OXIDO|ÓXIDO|SIENA|UMBRA|PERLA|PERLADO|ALUMINIO|METALIZADO|DORADO|PLATA|BRONCE|COBRE|GRIS|BEIGE|MARFIL|CAFE|CAFÉ|MARRON|MARRÓN|CAOBA|NOGAL|WENGUE|TRANSPARENTE)\b/;

  return patronPintura.test(combined);
};

export default function SCEntonacion({
  inventario,
  onClose,
  supervisorProfile,
  scannedQrTarget,
  setScannedQrTarget,
  isMinimized = false
}) {
  // Estados para la Vista 1 (Buscador)
  const [sistemaColor, setSistemaColor] = useState('PANTONE');
  const [codigoObjetivo, setCodigoObjetivo] = useState('');
  const [colorEncontrado, setColorEncontrado] = useState(null); // null = inicio, false = no existe, objeto = existe
  const [recetaExistente, setRecetaExistente] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchFeedback, setSearchFeedback] = useState('');
  const [showEtpModal, setShowEtpModal] = useState(false);
  const [etpPreAuthorized, setEtpPreAuthorized] = useState(false);
  const [showOperarioModal, setShowOperarioModal] = useState(false);
  const [savedColorId, setSavedColorId] = useState(null);
  const [savedColorData, setSavedColorData] = useState(null);

  // Estados para la Vista 2 (Formulación y Modo Ensayo)
  const [showFormulacion, setShowFormulacion] = useState(false);
  const [isEnsayoMode, setIsEnsayoMode] = useState(false);
  const [notasEnsayo, setNotasEnsayo] = useState('');

  // Tabla acumulativa
  const [filasReceta, setFilasReceta] = useState([]); // { id_referencia, descripcion, gramos }
  const [selectedPPG, setSelectedPPG] = useState(null);
  const [gramosInput, setGramosInput] = useState('');
  const [gramosExtra, setGramosExtra] = useState({});
  // Escáner
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const scannerRef = useRef(null);

  // Estados para cálculo de producción
  const [targetGramos, setTargetGramos] = useState('');

  // Estados Catálogo y Filtro de Ensayos
  const [showCatalogModal, setShowCatalogModal] = useState(false);
  const [catalogColors, setCatalogColors] = useState([]);
  const [catalogFilter, setCatalogFilter] = useState('TODOS'); // 'TODOS' | 'APROBADOS' | 'ENSAYOS' | 'REVISION'
  const [catalogSearch, setCatalogSearch] = useState('');
  const debouncedCatalogSearch = useDebouncedValue(catalogSearch, 250);
  const [visibleCatalogLimit, setVisibleCatalogLimit] = useState(30);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(false);
  const [cameFromCatalog, setCameFromCatalog] = useState(false);
  const [currentView, setCurrentView] = useState('inicio'); // 'inicio' | 'catalogo' | 'detalle' | 'formulacion'
  const [selectedColor, setSelectedColor] = useState(null);
  const [showViewSheetModal, setShowViewSheetModal] = useState(false);
  const [showSpectroLightbox, setShowSpectroLightbox] = useState(false);
  const [isUploadingSpectroPhoto, setIsUploadingSpectroPhoto] = useState(false);

  // Caché en memoria de fichas individuales ya descargadas (evita re-descargar Base64 repetidas veces)
  const colorDetailCacheRef = useRef(new Map());
  const catalogLastFetchRef = useRef(0);

  // ============================================================================
  // ESTADO UNIFICADO DE AUTORIZACIÓN CON CLAVE (MODIFICAR / ELIMINAR COLOR)
  // ============================================================================
  const [securityModal, setSecurityModal] = useState({
    isOpen: false,
    actionType: null, // 'EDIT_ETP' | 'EDIT_BALANZA' | 'DELETE_COLOR'
    targetColor: null,
    username: supervisorProfile?.email || '',
    password: '',
    error: '',
    isVerifying: false
  });

  useEffect(() => {
    if (supervisorProfile?.email && !securityModal.username) {
      setSecurityModal((prev) => ({ ...prev, username: supervisorProfile.email }));
    }
  }, [supervisorProfile, securityModal.username]);

  // ============================================================================
  // ESTADO DEL CONFIGURADOR DE IMPRESIÓN (ETIQUETA 100x80 TÉRMICA Y FICHA TÉCNICA)
  // ============================================================================
  const [printConfigModal, setPrintConfigModal] = useState(() => {
    let saved = null;
    try {
      const raw = localStorage.getItem(PRINT_PREFS_STORAGE_KEY);
      if (raw) saved = JSON.parse(raw);
    } catch (_) {}

    return {
      isOpen: false,
      mode: 'label', // 'label' (Etiqueta Muestra) | 'sheet' (Ficha Técnica)
      dataToPrint: null,
      labelConfig: {
        presetId: saved?.labelConfig?.presetId || '100x80',
        customWidthMm: saved?.labelConfig?.customWidthMm || 100,
        customHeightMm: saved?.labelConfig?.customHeightMm || 80,
        orientation: saved?.labelConfig?.orientation || 'landscape',
        marginMm: saved?.labelConfig?.marginMm ?? 1.5,
        scalePct: saved?.labelConfig?.scalePct || 100,
        fitToPage: saved?.labelConfig?.fitToPage ?? true,
        density: saved?.labelConfig?.density || 'compacta'
      },
      sheetConfig: {
        presetId: saved?.sheetConfig?.presetId || 'letter',
        customWidthMm: saved?.sheetConfig?.customWidthMm || 216,
        customHeightMm: saved?.sheetConfig?.customHeightMm || 279,
        orientation: saved?.sheetConfig?.orientation || 'portrait',
        marginMm: saved?.sheetConfig?.marginMm ?? 10,
        scalePct: saved?.sheetConfig?.scalePct || 100,
        fitToPage: saved?.sheetConfig?.fitToPage ?? true,
        fontSizePt: saved?.sheetConfig?.fontSizePt || 11
      }
    };
  });

  const openPrintConfigurator = (mode, customData = null) => {
    setPrintConfigModal((prev) => ({
      ...prev,
      isOpen: true,
      mode,
      dataToPrint: customData || fichaConsolidada
    }));
  };

  const updateActivePrintSettings = (patch) => {
    setPrintConfigModal((prev) => {
      const key = prev.mode === 'label' ? 'labelConfig' : 'sheetConfig';
      const updatedSection = {
        ...prev[key],
        ...patch
      };

      // Si cambia el preset, sugerir orientación, margen y densidad recomendados
      if (patch.presetId && patch.presetId !== prev[key].presetId) {
        const found = LABEL_PAGE_PRESETS.find((p) => p.id === patch.presetId);
        if (found) {
          updatedSection.orientation = found.defaultOrientation;
          updatedSection.marginMm = found.defaultMarginMm;
          if (prev.mode === 'label') {
            updatedSection.density = found.defaultDensity;
          }
          if (patch.presetId !== 'custom') {
            updatedSection.customWidthMm = found.widthMm;
            updatedSection.customHeightMm = found.heightMm;
          }
        }
      }

      const nextState = {
        ...prev,
        [key]: updatedSection
      };

      try {
        localStorage.setItem(
          PRINT_PREFS_STORAGE_KEY,
          JSON.stringify({
            labelConfig: nextState.labelConfig,
            sheetConfig: nextState.sheetConfig
          })
        );
      } catch (_) {}

      return nextState;
    });
  };

  const handleConfirmAndPrint = () => {
    const payload = printConfigModal.dataToPrint || fichaConsolidada;
    if (!payload) return;

    if (printConfigModal.mode === 'label') {
      printColorSampleBackLabel(payload, printConfigModal.labelConfig);
    } else {
      printFullTechnicalSheetA4(payload, printConfigModal.sheetConfig);
    }
    setPrintConfigModal((prev) => ({ ...prev, isOpen: false }));
  };

  const openCatalog = async (forceRefresh = false) => {
    setCurrentView('catalogo');
    setShowCatalogModal(true);

    // Reutilizar catálogo en memoria si se consultó hace menos de 5 minutos (0 KB de Egress)
    const now = Date.now();
    if (!forceRefresh && catalogColors.length > 0 && now - catalogLastFetchRef.current < 300000) {
      return;
    }

    setIsLoadingCatalog(true);
    try {
      let { data, error } = await supabase
        .from('colores_aprobados')
        .select(COLOR_CATALOG_LIGHT_COLS)
        .order('sistema_color', { ascending: true })
        .order('codigo_objetivo', { ascending: true })
        .limit(250);

      if (error) {
        // Fallback seguro sin JSONB ni Base64
        const fallback = await supabase
          .from('colores_aprobados')
          .select(COLOR_CATALOG_FALLBACK_COLS)
          .order('sistema_color', { ascending: true })
          .order('codigo_objetivo', { ascending: true })
          .limit(250);
        data = fallback.data;
        error = fallback.error;
      }

      if (!error && data) {
        setCatalogColors(data.map(normalizeLightCatalogRow));
        catalogLastFetchRef.current = Date.now();
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsLoadingCatalog(false);
    }
  };

  const handleSelectFromCatalog = async (color) => {
    setCameFromCatalog(true);
    setSelectedColor(color);
    setSistemaColor(color.sistema_color);
    setCodigoObjetivo(color.codigo_objetivo);
    setSavedColorId(color.id);
    setSavedColorData(color);
    setShowCatalogModal(false);
    setCurrentView('detalle');

    // Si ya tenemos el detalle completo + receta cacheados en memoria, evitar re-descarga
    const cachedEntry = colorDetailCacheRef.current.get(color.id);
    if (cachedEntry && !color._forceReload) {
      setColorEncontrado(cachedEntry.color);
      setSelectedColor(cachedEntry.color);
      setSavedColorData(cachedEntry.color);
      setRecetaExistente(cachedEntry.receta);
      return;
    }

    setIsSearching(true);
    try {
      // Carga bajo demanda ÚNICAMENTE del registro individual seleccionado (con su foto/ETP) + su receta
      const needFullColorFetch = Boolean(color._isLightCatalogRow || !color.procedimiento_preparacion?.formulacion_pastas);
      const [colorRes, recetaRes] = await Promise.all([
        needFullColorFetch
          ? supabase.from('colores_aprobados').select('*').eq('id', color.id).single()
          : Promise.resolve({ data: color, error: null }),
        supabase
          .from('recetas_detalle')
          .select(RECETA_DETALLE_COLS)
          .eq('id_color', color.id)
      ]);

      const fullColor = colorRes?.data || color;
      const recetaList = recetaRes?.data || [];

      colorDetailCacheRef.current.set(color.id, { color: fullColor, receta: recetaList });
      setColorEncontrado(fullColor);
      setSelectedColor(fullColor);
      setSavedColorData(fullColor);
      setRecetaExistente(recetaList);
    } catch (e) {
      console.error(e);
      setColorEncontrado(color);
    } finally {
      setIsSearching(false);
    }
  };

  // Si se abre SCEntonacion desde el Lector QR (o enlace directo ?qr=COLOR), buscar puntual y abrir ese color (sin descargar toda la tabla)
  useEffect(() => {
    if (!scannedQrTarget || scannedQrTarget.type !== 'COLOR') return;
    let isMounted = true;

    const loadScannedColor = async () => {
      try {
        setIsSearching(true);
        const targetId = String(scannedQrTarget.id || '').trim();
        const targetFicha = String(scannedQrTarget.idFicha || '').trim().toUpperCase();
        const targetCode = String(scannedQrTarget.codigo || '').trim().toUpperCase();
        const targetSys = String(scannedQrTarget.sistema || '').trim().toUpperCase();

        let matched = null;

        // 1. Búsqueda directa por ID (1 sola fila)
        if (targetId) {
          const { data } = await supabase
            .from('colores_aprobados')
            .select('*')
            .eq('id', targetId)
            .maybeSingle();
          if (data) matched = data;
        }

        // 2. Búsqueda directa por código (+ sistema opcional) (máx 1 fila)
        if (!matched && targetCode) {
          let q = supabase.from('colores_aprobados').select('*').eq('codigo_objetivo', targetCode);
          if (targetSys) q = q.eq('sistema_color', targetSys);
          const { data: exactRows } = await q.limit(1);
          if (Array.isArray(exactRows) && exactRows.length > 0) {
            matched = exactRows[0];
          } else {
            const safeTargetCode = sanitizePostgrestSearchTerm(targetCode, { maxLength: 80 });
            if (safeTargetCode) {
              const { data: partialRows } = await supabase
                .from('colores_aprobados')
                .select('*')
                .ilike('codigo_objetivo', `%${safeTargetCode}%`)
                .limit(1);
              if (Array.isArray(partialRows) && partialRows.length > 0) {
                matched = partialRows[0];
              }
            }
          }
        }

        // 3. Fallback solo si viene ID de ficha sin ID ni código: consultar proyección ligera sin imágenes
        if (!matched && targetFicha) {
          const { data: lightColors } = await supabase
            .from('colores_aprobados')
            .select(COLOR_CATALOG_LIGHT_COLS)
            .order('created_at', { ascending: false })
            .limit(250);
          if (Array.isArray(lightColors)) {
            const lightMatched = lightColors
              .map(normalizeLightCatalogRow)
              .find((c) => buildTechnicalSheetId(c) === targetFicha);
            if (lightMatched) {
              matched = lightMatched;
            }
          }
        }

        if (!isMounted) return;

        if (matched) {
          await handleSelectFromCatalog(matched);
          setShowViewSheetModal(true);
        }
      } catch (err) {
        console.error('Error abriendo color desde QR:', err);
      } finally {
        if (isMounted) {
          setIsSearching(false);
          if (setScannedQrTarget) setScannedQrTarget(null);
        }
      }
    };

    loadScannedColor();
    return () => {
      isMounted = false;
    };
  }, [scannedQrTarget]);

  // Catálogo completo de inventario del almacén en memoria (con respaldo localforage y Supabase)
  const [catalogoInventario, setCatalogoInventario] = useState(() =>
    Array.isArray(inventario) && inventario.length > 0 ? inventario : []
  );

  useEffect(() => {
    if (Array.isArray(inventario) && inventario.length > 0) {
      setCatalogoInventario(inventario);
      return;
    }

    let isMounted = true;
    const cargarRespaldoInventario = async () => {
      try {
        const cached = await localforage.getItem('cdi_mrp_processed_cache_v3');
        if (
          isMounted &&
          cached?.inventario &&
          Array.isArray(cached.inventario) &&
          cached.inventario.length > 0
        ) {
          setCatalogoInventario(cached.inventario);
          return;
        }

        const rawCached = await localforage.getItem('cdi_mrp_raw_inv_v1');
        if (isMounted && Array.isArray(rawCached) && rawCached.length > 0) {
          setCatalogoInventario(rawCached);
          return;
        }

        if (!supervisorProfile) return;

        const { data, error } = await supabase.from('inventario').select('*').limit(3000);
        if (isMounted && !error && Array.isArray(data) && data.length > 0) {
          const mapped = data.map((item) => ({
            id_referencia:
              item.id_referencia ||
              item.idreferencia ||
              item['Id Referencia'] ||
              item.codigo ||
              '',
            idreferencia:
              item.idreferencia ||
              item.id_referencia ||
              item['Id Referencia'] ||
              item.codigo ||
              '',
            descripcion:
              item.descripcion ||
              item.referencia ||
              item['Descripcion'] ||
              item['Referencia'] ||
              '',
            referencia:
              item.referencia ||
              item.descripcion ||
              item['Referencia'] ||
              item['Descripcion'] ||
              '',
            grupo: item.grupo || item['Grupo'] || '',
            subgrupo: item.subgrupo || item['Subgrupo'] || '',
            linea: item.linea || item['Linea'] || ''
          }));
          setCatalogoInventario(mapped);
        }
      } catch (err) {
        console.warn('Error cargando respaldo de inventario en SC Color:', err);
      }
    };

    cargarRespaldoInventario();
    return () => {
      isMounted = false;
    };
  }, [inventario, supervisorProfile]);

  // Opciones de inventario de almacén filtradas para pinturas, pastas, tintas y bases
  const ppgOptions = useMemo(() => {
    const list =
      Array.isArray(catalogoInventario) && catalogoInventario.length > 0
        ? catalogoInventario
        : Array.isArray(inventario)
        ? inventario
        : [];

    const filtrados = list.filter((item) => esInsumoPinturaOPasta(item));
    const fuenteOpciones =
      filtrados.length > 0
        ? filtrados
        : list.filter((item) => {
            const combined = `${item?.id_referencia || item?.codigo || ''} ${item?.descripcion || item?.referencia || ''} ${item?.grupo || ''} ${item?.subgrupo || ''}`.toUpperCase();
            return !esInsumoExcluidoCarpinteriaOFerreteria(combined);
          });

    return fuenteOpciones
      .map((item) => {
        const codigo = String(
          item.id_referencia ||
            item.idreferencia ||
            item.codigo ||
            item['Id Referencia'] ||
            ''
        ).trim();
        const descripcion = String(
          item.descripcion ||
            item.referencia ||
            item['Descripcion'] ||
            item['Referencia'] ||
            ''
        ).trim();

        if (!codigo && !descripcion) return null;

        const label =
          codigo && descripcion && !descripcion.toUpperCase().includes(codigo.toUpperCase())
            ? `${codigo} - ${descripcion}`
            : descripcion || codigo;

        return {
          value: codigo || descripcion,
          label: label,
          codigo: codigo,
          descripcion: descripcion || codigo,
          grupo: item.grupo || item['Grupo'] || '',
          subgrupo: item.subgrupo || item['Subgrupo'] || ''
        };
      })
      .filter(Boolean);
  }, [catalogoInventario, inventario]);

  // Manejar Escáner
  useEffect(() => {
    if (isScannerOpen) {
      const scanner = new Html5QrcodeScanner(
        'reader',
        { fps: 10, qrbox: { width: 250, height: 250 } },
        false
      );
      scannerRef.current = scanner;

      scanner.render(
        (decodedText) => {
          const found = ppgOptions.find(
            (opt) => opt.value === decodedText || decodedText.includes(opt.value)
          );
          if (found) {
            setSelectedPPG(found);
            setIsScannerOpen(false);
            scanner.clear();
          } else {
            setSelectedPPG({
              value: decodedText,
              label: decodedText,
              descripcion: decodedText
            });
            setIsScannerOpen(false);
            scanner.clear();
          }
        },
        () => {}
      );

      return () => {
        if (scannerRef.current) {
          scannerRef.current.clear().catch((e) => console.error(e));
        }
      };
    }
  }, [isScannerOpen, ppgOptions]);

  const [showSearchDropdown, setShowSearchDropdown] = useState(false);
  const searchDropdownRef = useRef(null);

  // Coincidencias flexibles en tiempo real (catálogo + inventario PPG) al escribir en el buscador
  const sugerenciasBusqueda = useMemo(() => {
    const term = normalizeSearchText(codigoObjetivo);
    if (!term || term.length < 1) return [];

    const matches = [];
    const seen = new Set();

    // 1. Coincidencias en colores ya cargados del catálogo
    if (Array.isArray(catalogColors) && catalogColors.length > 0) {
      for (const c of catalogColors) {
        const proc = c.procedimiento_preparacion || {};
        if (
          matchesFlexibleSearch(codigoObjetivo, [
            c.codigo_objetivo,
            c.sistema_color,
            proc.cliente,
            proc.nombre_color,
            proc.codigo_color
          ])
        ) {
          const key = `cat_${c.id}`;
          if (!seen.has(key)) {
            seen.add(key);
            matches.push({
              source: 'catalogo',
              codigo: c.codigo_objetivo || '',
              descripcion: [c.sistema_color, proc.nombre_color, proc.cliente].filter(Boolean).join(' · '),
              colorItem: c
            });
            if (matches.length >= 6) break;
          }
        }
      }
    }

    // 2. Coincidencias en inventario PPG/almacén (desde 2 caracteres o código numérico)
    if (term.length >= 2 || /^\d+$/.test(term)) {
      const list =
        Array.isArray(catalogoInventario) && catalogoInventario.length > 0
          ? catalogoInventario
          : Array.isArray(inventario)
          ? inventario
          : [];

      for (const item of list) {
        if (!esInsumoPinturaOPasta(item)) continue;

        const cod = String(
          item.id_referencia ||
            item.idreferencia ||
            item.codigo ||
            item['Id Referencia'] ||
            ''
        ).trim();
        const desc = String(
          item.descripcion ||
            item.referencia ||
            item['Descripcion'] ||
            item['Referencia'] ||
            ''
        ).trim();

        if (
          matchesFlexibleSearch(codigoObjetivo, [
            cod,
            desc,
            item.grupo || item['Grupo'],
            item.subgrupo || item['Subgrupo']
          ])
        ) {
          const key = `inv_${cod}_${desc}`;
          if (!seen.has(key)) {
            seen.add(key);
            matches.push({ source: 'almacen', codigo: cod, descripcion: desc });
            if (matches.length >= 10) break;
          }
        }
      }
    }
    return matches;
  }, [codigoObjetivo, catalogColors, catalogoInventario, inventario]);

  // Cerrar sugerencias al hacer clic fuera del input
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (searchDropdownRef.current && !searchDropdownRef.current.contains(e.target)) {
        setShowSearchDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleBuscar = async (codigoForzado = null) => {
    const forced = typeof codigoForzado === 'string' ? codigoForzado : '';
    const rawSearch = String(forced || codigoObjetivo || '').trim();
    const codeToSearch = rawSearch.toUpperCase();
    if (!codeToSearch) return;
    setCameFromCatalog(false);
    setIsSearching(true);
    setColorEncontrado(null);
    setSearchFeedback('');
    setShowSearchDropdown(false);

    try {
      // 1. Buscar coincidencia exacta en colores_aprobados
      let { data: colorData, error: colorError } = await supabase
        .from('colores_aprobados')
        .select('*')
        .eq('sistema_color', sistemaColor)
        .eq('codigo_objetivo', codeToSearch)
        .maybeSingle();

      // 2. Búsqueda flexible por código, nombre, cliente o sistema sin exigir orden exacto
      if (!colorData) {
        const tokens = normalizeSearchText(rawSearch).split(' ').filter(Boolean);
        const primaryToken = tokens.reduce((longest, t) => (t.length > longest.length ? t : longest), '');
        const safeToken = sanitizePostgrestSearchTerm(primaryToken || codeToSearch, { maxLength: 80 });

        let candidateList = Array.isArray(catalogColors) && catalogColors.length > 0 ? catalogColors : [];
        if (candidateList.length === 0) {
          const { data: lightRows } = await supabase
            .from('colores_aprobados')
            .select(COLOR_CATALOG_LIGHT_COLS)
            .order('created_at', { ascending: false })
            .limit(250);
          if (Array.isArray(lightRows) && lightRows.length > 0) {
            candidateList = lightRows.map(normalizeLightCatalogRow);
            setCatalogColors(candidateList);
          }
        }

        let flexibleMatches = candidateList.filter((c) => {
          const proc = c.procedimiento_preparacion || {};
          return matchesFlexibleSearch(rawSearch, [
            c.codigo_objetivo,
            c.sistema_color,
            proc.cliente,
            proc.nombre_color,
            proc.codigo_color,
            proc.acabado_produccion
          ]);
        });

        if (flexibleMatches.length === 0 && safeToken) {
          const { data: partialData } = await supabase
            .from('colores_aprobados')
            .select(COLOR_CATALOG_LIGHT_COLS)
            .or(`codigo_objetivo.ilike.%${safeToken}%,sistema_color.ilike.%${safeToken}%`)
            .limit(25);
          if (Array.isArray(partialData) && partialData.length > 0) {
            flexibleMatches = partialData.map(normalizeLightCatalogRow).filter((c) => {
              const proc = c.procedimiento_preparacion || {};
              return matchesFlexibleSearch(rawSearch, [
                c.codigo_objetivo,
                c.sistema_color,
                proc.cliente,
                proc.nombre_color,
                proc.codigo_color
              ]);
            });
          }
        }

        if (flexibleMatches.length === 1) {
          const { data: fullMatch } = await supabase
            .from('colores_aprobados')
            .select('*')
            .eq('id', flexibleMatches[0].id)
            .maybeSingle();
          if (fullMatch) {
            colorData = fullMatch;
            colorError = null;
          }
        } else if (flexibleMatches.length > 1) {
          setCatalogFilter('TODOS');
          setCatalogSearch(rawSearch);
          setShowCatalogModal(true);
          setSearchFeedback(`Se encontraron ${flexibleMatches.length} coincidencias para "${rawSearch}".`);
          setIsSearching(false);
          return;
        }
      }

      if (colorError || !colorData) {
        setColorEncontrado(false);
      } else {
        const { data: recetaData } = await supabase
          .from('recetas_detalle')
          .select(RECETA_DETALLE_COLS)
          .eq('id_color', colorData.id);

        colorDetailCacheRef.current.set(colorData.id, {
          color: colorData,
          receta: recetaData || []
        });
        setColorEncontrado(colorData);
        setSelectedColor(colorData);
        setSavedColorId(colorData.id);
        setSavedColorData(colorData);
        setRecetaExistente(recetaData || []);
        setCurrentView('detalle');
      }
    } catch (e) {
      console.error(e);
      setColorEncontrado(false);
    } finally {
      setIsSearching(false);
    }
  };

  const agregarGramos = () => {
    if (!selectedPPG || !gramosInput || isNaN(gramosInput) || Number(gramosInput) <= 0) return;

    const gramos = Number(gramosInput);
    const idRef = selectedPPG.codigo || selectedPPG.value;
    const desc = selectedPPG.descripcion || selectedPPG.label;

    setFilasReceta((prev) => {
      const existe = prev.find((f) => f.id_referencia === idRef);
      if (existe) {
        return prev.map((f) =>
          f.id_referencia === idRef ? { ...f, gramos: f.gramos + gramos } : f
        );
      } else {
        return [...prev, { id_referencia: idRef, descripcion: desc, gramos }];
      }
    });

    setGramosInput('');
    setSelectedPPG(null);
  };

  const sumarGramosFila = (idRef) => {
    const extra = Number(gramosExtra[idRef]);
    if (!extra || isNaN(extra) || extra <= 0) return;

    setFilasReceta((prev) =>
      prev.map((f) => (f.id_referencia === idRef ? { ...f, gramos: f.gramos + extra } : f))
    );

    setGramosExtra((prev) => ({ ...prev, [idRef]: '' }));
  };

  const eliminarFila = (idRef) => {
    setFilasReceta((prev) => prev.filter((f) => f.id_referencia !== idRef));
  };

  const guardarReceta = async (guardarSoloComoEnsayo = false) => {
    if (filasReceta.length === 0) return;

    const codeCheck = validatePlantSubmissionText(codigoObjetivo, {
      fieldLabel: 'código objetivo',
      maxLength: 80,
      allowNewlines: false
    });
    if (!codeCheck.valid) {
      alert(codeCheck.error);
      return;
    }

    const notasCheck = validatePlantSubmissionText(notasEnsayo, {
      fieldLabel: 'notas del ensayo',
      maxLength: 1000,
      allowNewlines: true
    });
    if (!notasCheck.valid) {
      alert(notasCheck.error);
      return;
    }

    const rawCode = codeCheck.value.toUpperCase();
    const codObj =
      rawCode ||
      `ENSAYO-${new Date().toISOString().slice(5, 10).replace('-', '')}-${Math.floor(
        100 + Math.random() * 900
      )}`;

    if (!codigoObjetivo.trim()) {
      setCodigoObjetivo(codObj);
    }

    setIsSearching(true);
    setSearchFeedback('⏳ GUARDANDO...');

    try {
      const totalGramos = filasReceta.reduce((sum, f) => sum + f.gramos, 0);
      let colorId;
      const esEnsayoFlag = Boolean(isEnsayoMode || guardarSoloComoEnsayo);

      const formulacionPastas = filasReceta.map((f) => ({
        codigo: f.id_referencia,
        nombre: f.descripcion,
        gramos: Number(f.gramos.toFixed(2)),
        porcentaje: Number(((f.gramos / totalGramos) * 100).toFixed(2))
      }));

      if (colorEncontrado && colorEncontrado.id) {
        colorId = colorEncontrado.id;
        const { error: delErr } = await supabase
          .from('recetas_detalle')
          .delete()
          .eq('id_color', colorId);
        if (delErr) throw delErr;

        const prevProc = colorEncontrado.procedimiento_preparacion || {};
        const safeUpdate = sanitizeColorEtpPayload({
          procedimiento_preparacion: {
            ...prevProc,
            es_ensayo: esEnsayoFlag,
            notas_ensayo: notasCheck.value || prevProc.notas_ensayo || '',
            formulacion_pastas: formulacionPastas,
            total_gramos_muestra: totalGramos
          }
        });
        await supabase
          .from('colores_aprobados')
          .update(safeUpdate)
          .eq('id', colorId);
      } else {
        const safeInsert = sanitizeColorEtpPayload({
          sistema_color: sistemaColor,
          codigo_objetivo: codObj,
          color_hexadecimal: '#cccccc',
          estado_aprobacion: 'borrador',
          procedimiento_preparacion: {
            es_ensayo: esEnsayoFlag,
            notas_ensayo: notasCheck.value || '',
            cliente: esEnsayoFlag ? 'ENSAYO DE LABORATORIO (PRUEBA)' : 'USO GENERAL PLANTA',
            formulacion_pastas: formulacionPastas,
            total_gramos_muestra: totalGramos,
            acabado_muestra_fisica:
              'BRILLANTE (Estándar Sellado Anti-Contaminación para Espectrofotómetro)'
          }
        });
        const { data: nuevoColor, error: colorError } = await supabase
          .from('colores_aprobados')
          .insert(safeInsert)
          .select()
          .single();

        if (colorError) throw colorError;
        colorId = nuevoColor.id;
      }

      const detalles = filasReceta.map((f) => ({
        id_color: colorId,
        id_referencia_ppg: f.id_referencia,
        nombre_base: f.descripcion,
        porcentaje_final: Number(((f.gramos / totalGramos) * 100).toFixed(2))
      }));

      const { error: recetaError } = await supabase.from('recetas_detalle').insert(detalles);
      if (recetaError) throw recetaError;

      setSavedColorId(colorId);
      setSavedColorData({ id: colorId, codigo_objetivo: codObj });

      if (guardarSoloComoEnsayo) {
        setSearchFeedback('✅ ¡Ensayo guardado! Abriendo vista del ensayo...');
        setShowFormulacion(false);
        setFilasReceta([]);
        const { data: refreshedColor } = await supabase
          .from('colores_aprobados')
          .select('*')
          .eq('id', colorId)
          .single();
        if (refreshedColor) {
          setColorEncontrado(refreshedColor);
          setSelectedColor(refreshedColor);
          setRecetaExistente(detalles);
          setCurrentView('detalle');
        }
      } else {
        setSearchFeedback('✅ ¡Fórmula guardada como borrador! Complete la ETP.');
        alert('✅ Fórmula guardada exitosamente. A continuación declare el proceso de la muestra.');
        setShowOperarioModal(true);
      }
    } catch (e) {
      console.error(e);
      const safeMsg = formatSafeErrorMessage(e, 'No se pudo guardar la formulación del color.');
      setSearchFeedback(safeMsg);
      alert(safeMsg);
    } finally {
      setIsSearching(false);
    }
  };

  // ============================================================================
  // APERTURA Y EJECUCIÓN DEL MODAL DE SEGURIDAD (MODIFICAR / BORRAR CON CLAVE)
  // ============================================================================
  const requestProtectedAction = (actionType, targetColorObj = null) => {
    setSecurityModal({
      isOpen: true,
      actionType,
      targetColor: targetColorObj || colorEncontrado,
      username: supervisorProfile?.email || '',
      password: '',
      error: '',
      isVerifying: false
    });
  };

  const handleExecuteProtectedAction = async () => {
    if (!securityModal.password.trim()) {
      setSecurityModal((prev) => ({
        ...prev,
        error: 'Por favor ingresa tu clave de Supervisor de Pintura Líquida o Administrador.'
      }));
      return;
    }

    setSecurityModal((prev) => ({ ...prev, isVerifying: true, error: '' }));

    try {
      const authResult = await verifySupervisorCredentials({
        emailOrUsername: securityModal.username,
        password: securityModal.password,
        fallbackProfile: supervisorProfile,
        requirePaintOrAdmin: true
      });

      if (!authResult.ok) {
        setSecurityModal((prev) => ({
          ...prev,
          isVerifying: false,
          error: authResult.error || '❌ Clave incorrecta. Acceso denegado.'
        }));
        return;
      }

      const actionType = securityModal.actionType;
      const targetColor = securityModal.targetColor || colorEncontrado;

      // Cerrar modal de seguridad tras verificar con éxito
      setSecurityModal((prev) => ({
        ...prev,
        isOpen: false,
        password: '',
        error: '',
        isVerifying: false
      }));

      if (actionType === 'EDIT_ETP' && targetColor) {
        setSavedColorId(targetColor.id);
        setSavedColorData(targetColor);
        setEtpPreAuthorized(true);
        setShowEtpModal(true);
      } else if (actionType === 'EDIT_BALANZA' && targetColor) {
        const savedPastas = targetColor?.procedimiento_preparacion?.formulacion_pastas || [];
        setFilasReceta(
          recetaExistente.map((req) => {
            const matchSaved = savedPastas.find(
              (p) => p.codigo === req.id_referencia_ppg || p.nombre === req.nombre_base
            );
            return {
              id_referencia: req.id_referencia_ppg,
              descripcion: req.nombre_base,
              gramos: matchSaved?.gramos
                ? Number(matchSaved.gramos)
                : Number(req.porcentaje_final)
            };
          })
        );
        setIsEnsayoMode(Boolean(targetColor?.procedimiento_preparacion?.es_ensayo));
        setNotasEnsayo(targetColor?.procedimiento_preparacion?.notas_ensayo || '');
        setShowFormulacion(true);
      } else if (actionType === 'DELETE_COLOR' && targetColor) {
        setIsSearching(true);
        try {
          // 1. Eliminar primero ingredientes hijos en recetas_detalle
          const { error: errDetalles } = await supabase
            .from('recetas_detalle')
            .delete()
            .eq('id_color', targetColor.id);

          if (errDetalles) throw errDetalles;

          // 2. Eliminar registro principal en colores_aprobados
          const { error: errColor } = await supabase
            .from('colores_aprobados')
            .delete()
            .eq('id', targetColor.id);

          if (errColor) throw errColor;

          // 3. Actualizar estado local y catálogo de forma optimista (sin re-descargar la tabla)
          colorDetailCacheRef.current.delete(targetColor.id);
          setCatalogColors((prev) => prev.filter((c) => c.id !== targetColor.id));

          if (colorEncontrado && colorEncontrado.id === targetColor.id) {
            setColorEncontrado(null);
            setSelectedColor(null);
            setRecetaExistente([]);
            setShowEtpModal(false);
            if (cameFromCatalog) {
              setCurrentView('catalogo');
              setShowCatalogModal(true);
            } else {
              setCurrentView('inicio');
            }
          }

          alert(
            `🗑️ El color "${targetColor.sistema_color} - ${targetColor.codigo_objetivo}" fue eliminado correctamente por ${authResult.user.nombre} (${authResult.user.rol}).`
          );
        } catch (delErr) {
          console.error('Error eliminando color:', delErr);
          alert(formatSafeErrorMessage(delErr, 'No se pudo eliminar el color seleccionado.'));
        } finally {
          setIsSearching(false);
        }
      }
    } catch (err) {
      console.error(err);
      setSecurityModal((prev) => ({
        ...prev,
        isVerifying: false,
        error: 'Error inesperado al verificar credenciales.'
      }));
    }
  };

  // Datos consolidados del color seleccionado para resumen, etiqueta QR e impresión A4
  const fichaConsolidada = useMemo(() => {
    if (!colorEncontrado) return null;
    const proc = colorEncontrado.procedimiento_preparacion || {};
    const savedPastas = Array.isArray(proc.formulacion_pastas) ? proc.formulacion_pastas : [];

    const formulacion =
      recetaExistente.length > 0
        ? recetaExistente.map((r) => {
            const match = savedPastas.find(
              (p) => p.codigo === r.id_referencia_ppg || p.nombre === r.nombre_base
            );
            const pct = Number(r.porcentaje_final || 0);
            const gramosCalc =
              targetGramos > 0
                ? Number(((pct / 100) * parseFloat(targetGramos)).toFixed(1))
                : match?.gramos !== undefined
                ? Number(match.gramos)
                : pct;
            return {
              codigo: r.id_referencia_ppg || 'BASE',
              nombre: r.nombre_base || 'TINTA / PASTA',
              gramos: gramosCalc,
              porcentaje: pct
            };
          })
        : savedPastas;

    const idFichaTecnica = buildTechnicalSheetId(colorEncontrado);
    const deltaEVal =
      colorEncontrado.tolerancia_delta_e ||
      proc.coordenadas_color?.deltaE ||
      'ΔE ≤ 0.8';
    const rawFondo = proc.fondo;
    const formattedFondo =
      typeof rawFondo === 'object' && rawFondo !== null
        ? `Base ${rawFondo.tipo || ''} (${rawFondo.color || ''}) • ${rawFondo.manos || ''} • Cat: ${
            rawFondo.catalizador || ''
          } • Disolv: ${rawFondo.disolvente || ''}`
        : typeof rawFondo === 'string' && rawFondo
        ? rawFondo
        : 'Aplicar fondo poliuretano según tono base.';

    return {
      id: colorEncontrado.id,
      id_ficha_tecnica: idFichaTecnica,
      es_ensayo: Boolean(proc.es_ensayo),
      notas_ensayo: proc.notas_ensayo || '',
      cliente: proc.cliente || colorEncontrado.cliente || 'USO GENERAL PLANTA',
      sistema_color: colorEncontrado.sistema_color || sistemaColor,
      codigo_color: proc.codigo_color || colorEncontrado.codigo_objetivo || codigoObjetivo,
      nombre_color:
        proc.nombre_color ||
        colorEncontrado.nombre_comercial ||
        colorEncontrado.codigo_objetivo ||
        '',
      sistema_pintura: proc.sistema_pintura || proc.tipo_recubrimiento || 'Poliuretano (PU)',
      sustrato_base:
        proc.sustrato_base ||
        colorEncontrado.sustrato_muestra ||
        colorEncontrado.sustrato_madera ||
        'MDF RH / Estándar',
      acabado_produccion: proc.acabado_produccion || 'Satinado',
      brillo: proc.brillo || colorEncontrado.nivel_brillo || '40',
      acabado_muestra_fisica:
        proc.acabado_muestra_fisica ||
        'BRILLANTE (Estándar Sellado Anti-Contaminación para Espectrofotómetro)',
      coordenadas_color: {
        ...(proc.coordenadas_color || {}),
        deltaE: proc.coordenadas_color?.deltaE || deltaEVal
      },
      tolerancia_delta_e: deltaEVal,
      imagen_muestra: proc.imagen_muestra || colorEncontrado.imagen_muestra || null,
      aprobado_por:
        proc.aprobado_por ||
        colorEncontrado.aprobado_por ||
        supervisorProfile?.nombre ||
        supervisorProfile?.name ||
        'Supervisor de Calidad',
      fecha_aprobacion:
        proc.fecha_aprobacion ||
        (colorEncontrado.updated_at
          ? new Date(colorEncontrado.updated_at).toISOString().split('T')[0]
          : new Date().toISOString().split('T')[0]),
      estado_aprobacion: colorEncontrado.estado_aprobacion || 'borrador',
      formulacion_pastas: formulacion,
      catalizador: colorEncontrado.catalizador_tipo || proc.catalizador || '50% (Ref: CAT-50)',
      disolvente: colorEncontrado.disolvente_tipo || proc.disolvente || '10% - 15% (PU)',
      viscosidad: proc.viscosidad || '18 - 20 seg',
      presion: proc.presion || '28 - 30 PSI',
      boquilla: proc.boquilla || '1.3 mm',
      manos: proc.manos || '2 Manos Cruzadas',
      preparacion: proc.preparacion || 'Lijado del sustrato con grano 220/320.',
      fondo: formattedFondo,
      color:
        typeof proc.color === 'string' && proc.color
          ? proc.color
          : 'Aplicar 2 manos cruzadas de entonador a presión estándar.',
      acabado:
        typeof proc.acabado === 'string' && proc.acabado
          ? proc.acabado
          : 'Aplicar barniz poliuretano según Acabado de Producción.'
    };
  }, [
    colorEncontrado,
    recetaExistente,
    targetGramos,
    sistemaColor,
    codigoObjetivo,
    supervisorProfile
  ]);

  // Subir o actualizar directamente la foto del resultado del ensayo de espectrofotometría
  const handleQuickSpectroPhotoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !colorEncontrado?.id) return;
    setIsUploadingSpectroPhoto(true);
    try {
      const compressed = await compressSpectroImage(file);
      const prevProc = colorEncontrado.procedimiento_preparacion || {};
      const nextProc = {
        ...prevProc,
        id_ficha_tecnica: buildTechnicalSheetId(colorEncontrado),
        imagen_muestra: compressed
      };

      const { error } = await supabase
        .from('colores_aprobados')
        .update({ procedimiento_preparacion: nextProc })
        .eq('id', colorEncontrado.id);

      if (error) throw error;

      const updatedColor = {
        ...colorEncontrado,
        procedimiento_preparacion: nextProc
      };
      colorDetailCacheRef.current.set(updatedColor.id, {
        color: updatedColor,
        receta: recetaExistente || []
      });
      setColorEncontrado(updatedColor);
      setSelectedColor(updatedColor);
      setSavedColorData(updatedColor);
    } catch (err) {
      console.error('Error guardando foto de espectrofotometría:', err);
      alert('No se pudo guardar la foto del resultado del ensayo.');
    } finally {
      setIsUploadingSpectroPhoto(false);
    }
  };

  const qrPayloadActual = useMemo(() => {
    if (!fichaConsolidada) return '';
    return buildColorQRPayload(fichaConsolidada);
  }, [fichaConsolidada]);

  // Filtrado de colores en el Catálogo (Todos, Aprobados, Revisión, Ensayos/Pruebas)
  useEffect(() => {
    setVisibleCatalogLimit(30);
  }, [catalogFilter, debouncedCatalogSearch, showCatalogModal]);

  const filteredCatalogColors = useMemo(() => {
    if (isMinimized) return [];
    return catalogColors.filter((c) => {
      const proc = c.procedimiento_preparacion || {};
      const isEnsayo = Boolean(
        proc.es_ensayo ||
          String(c.codigo_objetivo || '').toUpperCase().includes('ENSAYO') ||
          String(c.codigo_objetivo || '').toUpperCase().includes('PRUEBA')
      );

      if (catalogFilter === 'APROBADOS' && c.estado_aprobacion !== 'aprobado_produccion') {
        return false;
      }
      if (catalogFilter === 'ENSAYOS' && !isEnsayo && c.estado_aprobacion === 'aprobado_produccion') {
        return false;
      }
      if (catalogFilter === 'SOLO_ENSAYOS' && !isEnsayo) {
        return false;
      }

      if (debouncedCatalogSearch.trim()) {
        const match = matchesFlexibleSearch(debouncedCatalogSearch, [
          c.codigo_objetivo,
          c.sistema_color,
          proc.cliente,
          proc.nombre_color,
          proc.codigo_color,
          proc.acabado_produccion
        ]);
        if (!match) return false;
      }

      return true;
    });
  }, [catalogColors, catalogFilter, debouncedCatalogSearch, isMinimized]);

  // ============================================================================
  // RENDERIZADO DEL MODAL UNIFICADO DE SEGURIDAD (CLAVE SUPERVISOR / ADMIN)
  // ============================================================================
  const renderSecurityModal = () => {
    if (!securityModal.isOpen) return null;

    const isDelete = securityModal.actionType === 'DELETE_COLOR';
    const targetName = securityModal.targetColor
      ? `${securityModal.targetColor.sistema_color || ''} ${
          securityModal.targetColor.codigo_objetivo || ''
        }`.trim()
      : '';

    return (
      <div className="fixed inset-0 z-[260] bg-slate-950/80 flex items-center justify-center p-4 animate-in fade-in duration-150">
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 max-w-md w-full shadow-2xl border-2 border-slate-200 dark:border-slate-700 space-y-4">
          <div className="flex items-start gap-3.5">
            <div
              className={`p-3 rounded-2xl shrink-0 ${
                isDelete
                  ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400'
                  : 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-400'
              }`}
            >
              {isDelete ? <Trash2 size={24} /> : <Lock size={24} />}
            </div>
            <div>
              <span
                className={`inline-block text-[10px] font-black uppercase tracking-widest px-2.5 py-0.5 rounded-full mb-1 ${
                  isDelete
                    ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                    : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                }`}
              >
                Control de Seguridad • SC COLOR
              </span>
              <h3 className="font-black text-lg text-slate-900 dark:text-white uppercase leading-tight">
                {isDelete
                  ? 'Autorizar Eliminación de Color'
                  : 'Autorizar Modificación de Fórmula / Ficha'}
              </h3>
              <p className="text-xs font-bold text-slate-500 dark:text-slate-400 mt-1">
                Exclusivo para <strong>Supervisor de Pintura Líquida</strong> o{' '}
                <strong>Administrador</strong>.
              </p>
            </div>
          </div>

          {targetName && (
            <div
              className={`p-3 rounded-xl border text-xs font-black uppercase flex items-center justify-between ${
                isDelete
                  ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
                  : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200'
              }`}
            >
              <span>Color seleccionado:</span>
              <span className="font-mono text-sm">{targetName}</span>
            </div>
          )}

          {/* Contenedor sin <form> para impedir que el navegador sobrescriba contraseñas guardadas */}
          <div className="space-y-3" role="region" aria-label="Autorización de seguridad">
            <div>
              <label className="block text-[11px] font-black uppercase text-slate-500 dark:text-slate-400 mb-1">
                Usuario Corporativo Autorizado
              </label>
              <input
                type="text"
                name="sc_sec_auth_identifier"
                autoComplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                value={securityModal.username}
                onChange={(e) =>
                  setSecurityModal((prev) => ({
                    ...prev,
                    username: e.target.value,
                    error: ''
                  }))
                }
                placeholder="usuario@cdiexhibiciones.co"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white text-sm font-bold outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="block text-[11px] font-black uppercase text-slate-500 dark:text-slate-400 mb-1">
                Clave de Usuario (Supervisor Pintura Líquida / Admin)
              </label>
              <input
                type="text"
                name="sc_sec_auth_token_ mask"
                autoFocus
                autoComplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                style={{ WebkitTextSecurity: 'disc' }}
                value={securityModal.password}
                onChange={(e) =>
                  setSecurityModal((prev) => ({
                    ...prev,
                    password: e.target.value,
                    error: ''
                  }))
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleExecuteProtectedAction();
                  }
                }}
                placeholder="Ingresa tu clave real..."
                className="w-full px-4 py-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-center text-lg font-black tracking-widest outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {securityModal.error && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-300 dark:border-rose-700 text-xs font-black text-rose-600 dark:text-rose-300 text-center">
                {securityModal.error}
              </div>
            )}

            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                disabled={securityModal.isVerifying}
                onClick={() =>
                  setSecurityModal((prev) => ({
                    ...prev,
                    isOpen: false,
                    password: '',
                    error: '',
                    isVerifying: false
                  }))
                }
                className="flex-1 py-3 rounded-xl text-xs font-black uppercase text-slate-700 dark:text-slate-200 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={securityModal.isVerifying || !securityModal.password.trim()}
                onClick={handleExecuteProtectedAction}
                className={`flex-1 py-3 rounded-xl text-xs font-black uppercase text-white transition-colors shadow-md cursor-pointer ${
                  isDelete
                    ? 'bg-rose-600 hover:bg-rose-700 disabled:bg-slate-300'
                    : 'bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300'
                }`}
              >
                {securityModal.isVerifying
                  ? 'Verificando...'
                  : isDelete
                  ? 'Confirmar y Borrar'
                  : 'Verificar y Continuar'}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  // ============================================================================
  // RENDERIZADO DEL MODAL CONFIGURADOR DE IMPRESIÓN (ETIQUETA 100x80 Y FICHA A4)
  // ============================================================================
  const renderPrintConfigModal = () => {
    if (!printConfigModal.isOpen) return null;

    const isLabel = printConfigModal.mode === 'label';
    const activeCfg = isLabel ? printConfigModal.labelConfig : printConfigModal.sheetConfig;
    const resolved = resolvePrintDimensions(activeCfg);
    const dataObj = printConfigModal.dataToPrint || fichaConsolidada || {};

    return (
      <div className="fixed inset-0 z-[250] bg-slate-900/75 flex items-center justify-center p-3 sm:p-5 animate-in fade-in duration-150">
        <div className="bg-white dark:bg-[#111827] rounded-2xl max-w-3xl w-full shadow-xl border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col max-h-[92vh]">
          {/* Cabecera del Configurador */}
          <div className="px-5 py-4 bg-[#1E293B] text-white flex items-center justify-between border-b border-[#D4AF37]/30 shrink-0">
            <div className="flex items-center gap-3.5 min-w-0">
              <img
                src="/cdi-logo.png"
                alt="CDI Exhibiciones"
                width="400"
                height="332"
                className="h-9 w-auto object-contain drop-shadow-sm shrink-0"
              />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-widest px-2.5 py-0.5 rounded-full bg-[#2E435B] text-[#D4AF37] border border-[#D4AF37]/30">
                    Configurador de Impresión Industrial
                  </span>
                </div>
                <h3 className="text-base sm:text-lg font-bold text-white uppercase tracking-tight mt-1 truncate">
                  {isLabel
                    ? 'Imprimir Etiqueta de Muestra / Color (Térmica o Hoja)'
                    : 'Imprimir Ficha Técnica Completa de Producción'}
                </h3>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setPrintConfigModal((prev) => ({ ...prev, isOpen: false }))}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors cursor-pointer shrink-0"
            >
              <X size={18} />
            </button>
          </div>

          {/* Cambio rápido entre Etiqueta de Muestra y Ficha Técnica (Segmented Control) */}
          <div className="px-5 py-3 bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center bg-slate-200/75 dark:bg-slate-800/90 p-1 rounded-xl border border-slate-300/60 dark:border-slate-700/80">
              <button
                type="button"
                onClick={() => setPrintConfigModal((prev) => ({ ...prev, mode: 'label' }))}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer ${
                  isLabel
                    ? 'bg-white dark:bg-[#1E293B] text-[#0F172A] dark:text-white shadow-xs border-b-2 border-[#D4AF37]'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Etiqueta de Muestra (100×80 / Térmica)
              </button>
              <button
                type="button"
                onClick={() => setPrintConfigModal((prev) => ({ ...prev, mode: 'sheet' }))}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer ${
                  !isLabel
                    ? 'bg-white dark:bg-[#1E293B] text-[#0F172A] dark:text-white shadow-xs border-b-2 border-[#D4AF37]'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Ficha Técnica Completa (Carta / A4 / Oficio)
              </button>
            </div>
            <div className="text-xs font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
              Color:{' '}
              <span className="font-bold text-[#1E293B] dark:text-[#D4AF37]">
                {dataObj.sistema_color || dataObj.sistemaCatalogo}{' '}
                {dataObj.codigo_color || dataObj.codigoColor || dataObj.codigo_objetivo}
              </span>
            </div>
          </div>

          {/* Cuerpo del Configurador */}
          <div className="p-5 overflow-y-auto space-y-5 flex-1">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
              {/* Columna Izquierda: Parámetros de Papel, Formato y Escala */}
              <div className="md:col-span-7 space-y-4">
                {/* 1. Selección del Tamaño de Papel / Etiqueta */}
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-700 dark:text-slate-200 mb-1.5 flex items-center gap-1.5">
                    <Maximize2 size={14} className="text-[#2E435B] dark:text-[#D4AF37]" />
                    1. Selecciona el Tamaño de Etiqueta o Tipo de Hoja
                  </label>
                  <select
                    value={activeCfg.presetId}
                    onChange={(e) => updateActivePrintSettings({ presetId: e.target.value })}
                    className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-sm font-bold outline-none focus:border-[#2E435B] focus:ring-2 focus:ring-[#D4AF37]/30 cursor-pointer"
                  >
                    <optgroup label="🏷️ Etiquetas para Impresora Térmica (Rollo / Zebra / TSC)">
                      {LABEL_PAGE_PRESETS.filter((p) => p.category === 'termica').map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="📄 Hojas de Papel Estándar (Impresora Láser / Tinta)">
                      {LABEL_PAGE_PRESETS.filter((p) => p.category === 'hoja').map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="📐 Medida Libre en Milímetros">
                      {LABEL_PAGE_PRESETS.filter((p) => p.category === 'custom').map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </optgroup>
                  </select>

                  {/* Botones de Acceso Rápido a los formatos más usados en planta */}
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {[
                      { id: '100x80', tag: '100×80 mm (Estándar)' },
                      { id: '100x50', tag: '100×50 mm' },
                      { id: '80x50', tag: '80×50 mm' },
                      { id: 'letter', tag: 'Hoja Carta' },
                      { id: 'a4', tag: 'Hoja A4' },
                      { id: 'custom', tag: 'Personalizado' }
                    ].map((quick) => (
                      <button
                        key={quick.id}
                        type="button"
                        onClick={() => updateActivePrintSettings({ presetId: quick.id })}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold uppercase tabular-nums border transition-colors cursor-pointer ${
                          activeCfg.presetId === quick.id
                            ? 'bg-[#1E293B] text-white border-[#1E293B] shadow-2xs'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:border-[#2E435B]'
                        }`}
                      >
                        {quick.tag}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Campos de Ancho x Alto si eligió Tamaño Personalizado */}
                {activeCfg.presetId === 'custom' && (
                  <div className="grid grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-600 dark:text-slate-300 mb-1">
                        Ancho de Hoja / Etiqueta (mm)
                      </label>
                      <input
                        type="number"
                        min={25}
                        max={400}
                        value={activeCfg.customWidthMm}
                        onChange={(e) =>
                          updateActivePrintSettings({ customWidthMm: Number(e.target.value) })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-bold tabular-nums text-sm text-center focus:border-[#2E435B] focus:ring-2 focus:ring-[#D4AF37]/30 outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-600 dark:text-slate-300 mb-1">
                        Alto de Hoja / Etiqueta (mm)
                      </label>
                      <input
                        type="number"
                        min={20}
                        max={500}
                        value={activeCfg.customHeightMm}
                        onChange={(e) =>
                          updateActivePrintSettings({ customHeightMm: Number(e.target.value) })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-bold tabular-nums text-sm text-center focus:border-[#2E435B] focus:ring-2 focus:ring-[#D4AF37]/30 outline-none"
                      />
                    </div>
                  </div>
                )}

                {/* 2. Orientación y Márgenes */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold uppercase text-slate-700 dark:text-slate-200 mb-1">
                      2. Orientación de Impresión
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => updateActivePrintSettings({ orientation: 'landscape' })}
                        className={`py-2 px-3 rounded-lg text-xs font-semibold uppercase border transition-all cursor-pointer ${
                          activeCfg.orientation === 'landscape'
                            ? 'bg-[#1E293B] text-white border-[#1E293B]'
                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                        }`}
                      >
                        ▭ Horizontal
                      </button>
                      <button
                        type="button"
                        onClick={() => updateActivePrintSettings({ orientation: 'portrait' })}
                        className={`py-2 px-3 rounded-lg text-xs font-semibold uppercase border transition-all cursor-pointer ${
                          activeCfg.orientation === 'portrait'
                            ? 'bg-[#1E293B] text-white border-[#1E293B]'
                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                        }`}
                      >
                        ▯ Vertical
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase text-slate-700 dark:text-slate-200 mb-1">
                      3. Márgenes de Hoja
                    </label>
                    <select
                      value={activeCfg.marginMm}
                      onChange={(e) =>
                        updateActivePrintSettings({ marginMm: Number(e.target.value) })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs font-bold tabular-nums outline-none focus:border-[#2E435B] cursor-pointer"
                    >
                      <option value={0}>Sin margen (0 mm — Llenar 100% al borde)</option>
                      <option value={1.5}>Tamaño Completo (1.5 mm — Ideal 100×80)</option>
                      <option value={2}>Mínimo (2 mm)</option>
                      <option value={4}>Compacto (4 mm)</option>
                      <option value={8}>Estándar (8 mm)</option>
                      <option value={12}>Amplio (12 mm — Hoja Carta/A4)</option>
                    </select>
                  </div>
                </div>

                {/* 3. Escala, Formato y Ajuste a Tamaño de Hoja */}
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase text-slate-700 dark:text-slate-200 flex items-center gap-1.5 tabular-nums">
                      <Sliders size={14} className="text-[#2E435B] dark:text-[#D4AF37]" />
                      4. Escala y Ajuste a Tamaño Completo ({activeCfg.scalePct}%)
                    </span>
                    <div className="flex items-center gap-2">
                      {isLabel && (
                        <button
                          type="button"
                          onClick={() =>
                            updateActivePrintSettings({
                              presetId: '100x80',
                              marginMm: 1.5,
                              scalePct: 100,
                              fitToPage: true,
                              density: 'compacta'
                            })
                          }
                          className="px-2.5 py-1 rounded-lg bg-[#2E435B] hover:bg-[#1E293B] text-white text-[10px] font-semibold uppercase shadow-2xs cursor-pointer"
                        >
                          ⛶ Expandir 100% Etiqueta 100×80
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => updateActivePrintSettings({ scalePct: 100 })}
                        className="text-[11px] font-semibold text-[#2E435B] dark:text-[#D4AF37] hover:underline cursor-pointer"
                      >
                        Restablecer 100%
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-xs font-semibold tabular-nums text-slate-400">60%</span>
                    <input
                      type="range"
                      min={60}
                      max={150}
                      step={5}
                      value={activeCfg.scalePct}
                      onChange={(e) =>
                        updateActivePrintSettings({ scalePct: Number(e.target.value) })
                      }
                      className="flex-1 accent-[#1E293B] dark:accent-[#D4AF37] cursor-pointer"
                    />
                    <span className="text-xs font-semibold tabular-nums text-slate-400">150%</span>
                    <input
                      type="number"
                      min={60}
                      max={160}
                      value={activeCfg.scalePct}
                      onChange={(e) =>
                        updateActivePrintSettings({ scalePct: Number(e.target.value) || 100 })
                      }
                      className="w-16 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-center font-bold tabular-nums text-xs text-slate-900 dark:text-white focus:border-[#2E435B] focus:ring-2 focus:ring-[#D4AF37]/30 outline-none"
                    />
                  </div>

                  <label className="flex items-center gap-2.5 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={Boolean(activeCfg.fitToPage)}
                      onChange={(e) =>
                        updateActivePrintSettings({ fitToPage: e.target.checked })
                      }
                      className="w-4 h-4 rounded accent-[#1E293B] cursor-pointer"
                    />
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 tabular-nums">
                      Expandir al 100% del área útil de la etiqueta ({resolved.pageWidthMm}×{resolved.pageHeightMm} mm) sin reducir al centro
                    </span>
                  </label>

                  {isLabel ? (
                    <div className="pt-1">
                      <label className="block text-[11px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-1">
                        Diseño de Etiqueta de Muestra:
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        {[
                          { id: 'compacta', label: 'Tamaño Completo 100×80 (Sistema + Código + Brillo)' },
                          { id: 'mini_qr', label: 'Mini Compacta (60×40 / 50×25 mm)' }
                        ].map((d) => (
                          <button
                            key={d.id}
                            type="button"
                            onClick={() => updateActivePrintSettings({ density: d.id })}
                            className={`py-2 px-2.5 rounded-lg text-[11px] font-semibold uppercase border transition-all cursor-pointer ${
                              activeCfg.density === d.id
                                ? 'bg-[#1E293B] text-white border-[#1E293B]'
                                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                            }`}
                          >
                            {d.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="pt-1">
                      <label className="block text-[11px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-1">
                        Tamaño de Letra de la Ficha Técnica:
                      </label>
                      <div className="grid grid-cols-4 gap-2">
                        {[10, 11, 12, 14].map((pt) => (
                          <button
                            key={pt}
                            type="button"
                            onClick={() => updateActivePrintSettings({ fontSizePt: pt })}
                            className={`py-1.5 px-2 rounded-lg text-xs font-semibold tabular-nums uppercase border cursor-pointer ${
                              Number(activeCfg.fontSizePt) === pt
                                ? 'bg-[#1E293B] text-white border-[#1E293B]'
                                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                            }`}
                          >
                            {pt} pt
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Columna Derecha: Resumen Visual de Hoja e Instrucción de Selección de Impresora */}
              <div className="md:col-span-5 flex flex-col justify-between bg-slate-50 dark:bg-slate-800/80 rounded-xl p-4 border border-slate-200 dark:border-slate-700 space-y-4">
                <div className="text-center space-y-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400 block">
                    Proporción de Salida Configurada
                  </span>
                  <div className="text-base font-bold tabular-nums text-slate-900 dark:text-white">
                    {resolved.pageWidthMm} mm × {resolved.pageHeightMm} mm
                  </div>
                  <div className="text-xs font-semibold tabular-nums text-[#2E435B] dark:text-[#D4AF37]">
                    {resolved.orientation === 'landscape' ? '▭ Horizontal' : '▯ Vertical'} • Escala{' '}
                    {resolved.scalePct}% • Margen {resolved.marginMm} mm
                  </div>
                </div>

                {/* Representación a escala de la etiqueta (Sin QR, ocupando 100% del ancho) */}
                <div className="flex-1 flex items-center justify-center py-2">
                  <div
                    style={{
                      width:
                        resolved.pageWidthMm >= resolved.pageHeightMm
                          ? '216px'
                          : `${Math.max(
                              110,
                              Math.round((resolved.pageWidthMm / resolved.pageHeightMm) * 195)
                            )}px`,
                      height:
                        resolved.pageHeightMm > resolved.pageWidthMm
                          ? '195px'
                          : `${Math.max(
                              105,
                              Math.round((resolved.pageHeightMm / resolved.pageWidthMm) * 216)
                            )}px`
                    }}
                    className="bg-white text-slate-900 rounded-xl border-2 border-slate-900 shadow-lg p-3 flex flex-col justify-between text-left overflow-hidden relative"
                  >
                    <div className="border-b-2 border-slate-900 pb-1.5 flex justify-between items-start gap-1">
                      <div className="min-w-0">
                        <div className="text-[7.5px] font-black uppercase text-slate-600 truncate">
                          CDI • {dataObj.sistema_color || dataObj.sistemaCatalogo || 'SISTEMA COLOR'}
                        </div>
                        <div className="text-[12.5px] font-black uppercase truncate max-w-[130px] text-slate-950 leading-tight">
                          {dataObj.codigo_color || dataObj.codigoColor || 'CÓDIGO'}
                        </div>
                        <div className="text-[7px] font-black uppercase text-slate-700 truncate">
                          CLIENTE: {dataObj.cliente || 'PLANTA CDI'}
                        </div>
                      </div>
                      <div className="bg-slate-950 text-white px-2 py-1 rounded text-center shrink-0">
                        <div className="text-[6px] font-black uppercase text-amber-300 leading-none">
                          ACABADO REAL
                        </div>
                        <div className="text-[8.5px] font-black uppercase text-white leading-tight">
                          {dataObj.acabado_produccion || dataObj.acabadoProduccion || 'SATINADO'}
                        </div>
                        <div className="text-[7px] font-black text-slate-200 leading-tight">
                          Brillo: {dataObj.brillo || dataObj.glossLevel || '40'}%
                        </div>
                      </div>
                    </div>

                    <div className="my-auto py-1 space-y-1">
                      <div className="border border-slate-900 rounded px-2 py-1 truncate bg-slate-50">
                        <span className="text-[6.5px] font-black text-slate-500 block">
                          BRILLO DE LA PINTURA / ACABADO EN PLANTA
                        </span>
                        <span className="text-[9px] font-black text-slate-950 uppercase">
                          {dataObj.acabado_produccion || dataObj.acabadoProduccion || 'SATINADO'} — AL{' '}
                          {dataObj.brillo || dataObj.glossLevel || '40'}% (BRILLO 60°)
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1">
                        <div className="border border-slate-900 rounded px-1.5 py-0.5 truncate">
                          <span className="text-[6px] font-black text-slate-500 block">SISTEMA / CAT.</span>
                          <span className="text-[7.5px] font-black text-slate-900">
                            {dataObj.sistema_pintura || dataObj.sistemaPintura || 'Poliuretano (PU)'}
                          </span>
                        </div>
                        <div className="border border-slate-900 rounded px-1.5 py-0.5 truncate">
                          <span className="text-[6px] font-black text-slate-500 block">SUSTRATO</span>
                          <span className="text-[7.5px] font-black text-slate-900">
                            {dataObj.sustrato_base || dataObj.sustratoBase || 'MDF RH'}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="border border-slate-900 bg-amber-100 rounded px-1.5 py-0.5 text-[7px] font-black text-slate-950 truncate">
                      ⚠️ Muestra Sellada Brillante • Aplicar:{' '}
                      {dataObj.acabado_produccion || dataObj.acabadoProduccion || 'SATINADO'} (
                      {dataObj.brillo || dataObj.glossLevel || '40'}%)
                    </div>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-[11px] font-bold text-amber-950 dark:text-amber-200 leading-snug">
                  💡 <strong>Tip Impresora Térmica:</strong> En el cuadro de impresión de Windows/Chrome deja <strong>Orientación: Vertical</strong> y <strong>Márgenes: Ninguno</strong> para que el rollo térmico 100×80 mm salga al 100% sin girarse.
                </div>
              </div>
            </div>
          </div>

          {/* Pie del Configurador */}
          <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-900/80 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setPrintConfigModal((prev) => ({ ...prev, isOpen: false }))}
              className="px-4 py-2.5 rounded-lg text-xs font-semibold uppercase text-slate-700 dark:text-slate-200 bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer"
            >
              Cancelar
            </button>

            <button
              type="button"
              onClick={handleConfirmAndPrint}
              className="px-5 py-2.5 rounded-lg text-xs sm:text-sm font-bold uppercase tracking-wider tabular-nums bg-[#1E293B] hover:bg-[#0F172A] text-white dark:bg-[#F8FAFC] dark:text-[#0F172A] dark:hover:bg-slate-200 shadow-xs flex items-center gap-2 transition-all cursor-pointer"
            >
              <Printer size={17} />
              <span>
                Escoger Impresora e Imprimir ({resolved.pageWidthMm}×{resolved.pageHeightMm} mm)
              </span>
            </button>
          </div>
        </div>
      </div>
    );
  };

  // Suspender árbol visual mientras el módulo padre está minimizado (conserva formularios y estados en memoria)
  if (isMinimized) return null;

  // ============================================================================
  // VISTA A: FORMULACIÓN Y PESAJE EN LABORATORIO (CON MODO ENSAYOS)
  // ============================================================================
  if (showFormulacion) {
    const totalGramosActual = filasReceta.reduce((s, f) => s + f.gramos, 0);
    return (
      <div className="max-w-5xl mx-auto space-y-6 animate-fade-in pb-12">
        {renderSecurityModal()}
        {renderPrintConfigModal()}

        <div className="bg-white dark:bg-[#111827] p-5 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <button
              onClick={() => setShowFormulacion(false)}
              className="bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 p-2.5 rounded-xl transition-colors shadow-2xs cursor-pointer"
              title="Volver"
            >
              <ArrowLeft size={20} strokeWidth={2.2} />
            </button>
            <img
              src="/cdi-logo.png"
              alt="CDI Exhibiciones"
              width="400"
              height="332"
              className="h-11 w-auto object-contain drop-shadow-sm shrink-0 hidden sm:block"
            />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
                  Formulación Colorimétrica
                </h2>
                {isEnsayoMode && (
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold uppercase bg-slate-100 dark:bg-slate-800 text-[#1E293B] dark:text-[#D4AF37] border border-[#D4AF37]/40">
                    Modo Ensayo / Prueba
                  </span>
                )}
              </div>
              <p className="text-xs font-semibold mt-1 flex items-center gap-2">
                <span className="text-slate-500 uppercase tracking-wider">
                  COLOR OBJETIVO:
                </span>
                <span className="bg-[#1E293B] text-white px-2 py-0.5 rounded text-[11px] font-semibold">
                  {sistemaColor}
                </span>
                <span className="text-[#2E435B] dark:text-[#D4AF37] font-bold text-sm tabular-nums">
                  {codigoObjetivo || (isEnsayoMode ? 'ENSAYO DE PRUEBA' : 'SIN CÓDIGO')}
                </span>
              </p>
            </div>
          </div>

          {/* Selector Rápido: Fórmula Oficial vs Ensayo de Laboratorio */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setIsEnsayoMode(false)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  !isEnsayoMode
                    ? 'bg-[#1E293B] text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Fórmula Oficial
              </button>
              <button
                type="button"
                onClick={() => setIsEnsayoMode(true)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  isEnsayoMode
                    ? 'bg-[#2E435B] text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Modo Ensayo
              </button>
            </div>

            <button
              onClick={() => setShowFormulacion(false)}
              className="px-3.5 py-2 bg-[#FEF2F2] hover:bg-red-100 text-[#991B1B] font-semibold rounded-xl text-xs transition-colors border border-[#FECACA] cursor-pointer"
            >
              Cancelar
            </button>
          </div>
        </div>

        {/* Si está en Modo Ensayo, permitir editar código/nombre de ensayo y notas rápidas */}
        {isEnsayoMode && (
          <div className="bg-slate-50 dark:bg-slate-900/70 border border-slate-300 dark:border-slate-700 rounded-2xl p-4 grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
            <div className="md:col-span-5">
              <label className="block text-[11px] font-semibold uppercase text-slate-600 dark:text-slate-300 mb-1">
                Identificador del Ensayo / Muestra de Prueba
              </label>
              <input
                type="text"
                value={codigoObjetivo}
                onChange={(e) => setCodigoObjetivo(e.target.value.toUpperCase())}
                placeholder="Ej. ENSAYO-ROJO-01, PRUEBA-CLIENTE..."
                className="w-full px-3.5 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white font-bold tabular-nums text-sm uppercase focus:border-[#2E435B] focus:ring-2 focus:ring-[#D4AF37]/30 outline-none"
              />
            </div>
            <div className="md:col-span-7">
              <label className="block text-[11px] font-semibold uppercase text-slate-600 dark:text-slate-300 mb-1">
                Notas u Observaciones del Ensayo (Opcional)
              </label>
              <input
                type="text"
                value={notasEnsayo}
                onChange={(e) => setNotasEnsayo(e.target.value)}
                placeholder="Ej. Prueba variando 5% de tinte amarillo sobre MDF..."
                className="w-full px-3.5 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white font-medium text-sm focus:border-[#2E435B] focus:ring-2 focus:ring-[#D4AF37]/30 outline-none"
              />
            </div>
          </div>
        )}

        <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-end">
            <div className="col-span-12 md:col-span-7">
              <label className="block text-xs font-black text-slate-500 uppercase tracking-widest mb-2">
                Paso 1: Selecciona o Escribe la Base / Pasta PPG
              </label>
              <div className="flex gap-2">
                <div className="flex-1">
                  <CreatableSelect
                    isClearable
                    options={ppgOptions}
                    value={selectedPPG}
                    onChange={(val) => {
                      if (!val) {
                        setSelectedPPG(null);
                        return;
                      }
                      // Autocompletar automáticamente el Código oficial y la Descripción completa del almacén
                      setSelectedPPG({
                        value: val.codigo || val.value,
                        label: val.label,
                        codigo: val.codigo || val.value,
                        descripcion: val.descripcion || val.label
                      });
                    }}
                    onCreateOption={(inputValue) => {
                      const cleanInput = inputValue.trim().toUpperCase();
                      const newOption = {
                        value: cleanInput,
                        label: cleanInput,
                        codigo: cleanInput,
                        descripcion: cleanInput
                      };
                      setSelectedPPG(newOption);
                    }}
                    placeholder="Escribe (ej. 840, ECO-840, Blanco) o busca en inventario..."
                    className="text-base font-bold shadow-sm"
                    menuPosition="fixed"
                    menuPortalTarget={typeof document !== 'undefined' ? document.body : null}
                    closeMenuOnSelect={true}
                    blurInputOnSelect={true}
                    filterOption={(candidate, rawInput) => {
                      if (!rawInput) return true;
                      return matchesFlexibleSearch(rawInput, [
                        candidate.value,
                        candidate.label,
                        candidate.data?.codigo,
                        candidate.data?.descripcion,
                        candidate.data?.grupo,
                        candidate.data?.subgrupo
                      ]);
                    }}
                    isValidNewOption={(inputValue, selectValue, selectOptions) => {
                      if (!inputValue || !inputValue.trim()) return false;
                      // PASO 3: Solo mostrar "Crear manualmente" si NO hay coincidencias reales en el inventario del almacén
                      return selectOptions.length === 0;
                    }}
                    formatCreateLabel={(inputValue) => `➕ Crear "${inputValue}" manualmente`}
                    noOptionsMessage={({ inputValue }) =>
                      inputValue
                        ? `No hay coincidencias en almacén para "${inputValue}"`
                        : 'Escribe un código o nombre para buscar en almacén'
                    }
                    styles={{
                      control: (base) => ({
                        ...base,
                        borderRadius: '0.75rem',
                        borderColor: '#cbd5e1',
                        padding: '6px',
                        backgroundColor: '#ffffff',
                        minHeight: '48px'
                      }),
                      menuPortal: (base) => ({ ...base, zIndex: 99999 }),
                      option: (base, state) => ({
                        ...base,
                        color: '#0f172a',
                        backgroundColor: state.isFocused ? '#e2e8f0' : '#ffffff',
                        cursor: 'pointer',
                        padding: '12px 16px',
                        fontSize: '14px',
                        minHeight: '42px',
                        touchAction: 'manipulation'
                      }),
                      menu: (base) => ({
                        ...base,
                        borderRadius: '0.75rem',
                        overflow: 'hidden',
                        boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.2)'
                      })
                    }}
                  />
                </div>
                <button
                  onClick={() => setIsScannerOpen(true)}
                  className="bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 p-3.5 rounded-xl transition-colors flex items-center justify-center shrink-0 shadow-2xs cursor-pointer"
                  title="Escanear Código de Lata"
                >
                  <Camera size={22} />
                </button>
              </div>
            </div>
            <div className="col-span-8 md:col-span-3">
              <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                Paso 2: Gramos pesados (g)
              </label>
              <input
                type="number"
                value={gramosInput}
                onChange={(e) => setGramosInput(e.target.value)}
                placeholder="Ej. 50"
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white text-lg font-bold tabular-nums px-4 py-3 rounded-xl focus:outline-none focus:border-[#2E435B] focus:ring-2 focus:ring-[#D4AF37]/30 transition-colors shadow-2xs"
                onKeyDown={(e) => e.key === 'Enter' && agregarGramos()}
              />
            </div>
            <div className="col-span-4 md:col-span-2">
              <button
                onClick={agregarGramos}
                disabled={!selectedPPG || !gramosInput}
                className="w-full bg-[#1E293B] hover:bg-[#0F172A] disabled:bg-slate-300 text-white font-bold py-3.5 rounded-xl shadow-xs transition-colors flex items-center justify-center gap-2 h-[50px] text-xs uppercase tracking-wider cursor-pointer"
              >
                <Plus size={18} strokeWidth={2.5} /> Añadir
              </button>
            </div>
          </div>

          {isScannerOpen && (
            <div className="mt-6 p-6 border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-2xl bg-slate-50 dark:bg-slate-800/50 relative">
              <button
                onClick={() => setIsScannerOpen(false)}
                className="absolute top-4 right-4 text-slate-500 hover:text-red-500 z-10 bg-white dark:bg-slate-900 p-2 rounded-full shadow-sm"
              >
                <X size={24} />
              </button>
              <div
                id="reader"
                className="w-full max-w-md mx-auto overflow-hidden rounded-2xl shadow-inner border border-slate-200 bg-black"
              ></div>
              <p className="text-center text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mt-4 flex items-center justify-center gap-2">
                <Camera size={16} /> Apunta al código de barras de la lata o pasta
              </p>
            </div>
          )}
        </div>

        {/* Tabla Acumulativa */}
        <div className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
          <div className="px-5 py-4 bg-[#1E293B] flex flex-wrap justify-between items-center gap-4 text-white border-b border-[#D4AF37]/30">
            <h3 className="font-bold text-sm sm:text-base flex items-center gap-2 tracking-wider uppercase">
              <CheckCircle2 className="text-[#D4AF37]" size={20} />
              {isEnsayoMode ? 'ENSAYO EN BALANZA (PRUEBA)' : 'RECETA EN CURSO'}
            </h3>
            <div className="flex gap-3">
              <div className="bg-slate-800/90 px-3.5 py-1.5 rounded-xl flex flex-col items-end border border-slate-700">
                <span className="text-[10px] text-slate-400 font-bold tracking-wider uppercase">
                  Galones (Aprox)
                </span>
                <span className="font-bold text-slate-200 text-sm sm:text-base tabular-nums">
                  {(totalGramosActual / 3800).toFixed(2)} gal
                </span>
              </div>
              <div className="bg-slate-800/90 px-3.5 py-1.5 rounded-xl flex flex-col items-end border border-[#D4AF37]/30">
                <span className="text-[10px] text-slate-400 font-bold tracking-wider uppercase">
                  Peso Total
                </span>
                <span className="font-bold text-[#D4AF37] text-sm sm:text-base tabular-nums">
                  {totalGramosActual.toFixed(1)} g
                </span>
              </div>
            </div>
          </div>

          <div className="p-0 overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800">
                  <th className="p-4 pl-6 text-xs font-bold text-slate-500 uppercase tracking-wider">
                    Código / Pasta o Base PPG
                  </th>
                  <th className="p-4 text-xs font-bold text-slate-500 uppercase tracking-wider w-48">
                    Proporción
                  </th>
                  <th className="p-4 text-xs font-bold text-slate-500 uppercase tracking-wider text-right w-28">
                    Gramos
                  </th>
                  <th className="p-4 text-xs font-bold text-slate-500 uppercase tracking-wider text-right w-28">
                    % Fórmula
                  </th>
                  <th className="p-4 w-44 text-right pr-6 text-xs font-bold text-slate-500 uppercase tracking-wider">Ajuste</th>
                </tr>
              </thead>
              <tbody>
                {filasReceta.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="p-12 text-center bg-slate-50/50 dark:bg-slate-800/40"
                    >
                      <div className="inline-flex flex-col items-center justify-center opacity-50">
                        <FlaskConical size={36} className="mb-2 text-slate-400" />
                        <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                          Fórmula vacía
                        </span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filasReceta.map((f) => {
                    const pct = totalGramosActual > 0 ? (f.gramos / totalGramosActual) * 100 : 0;
                    return (
                      <tr
                        key={f.id_referencia}
                        className="border-b border-slate-100 dark:border-slate-800 hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="p-4 pl-6">
                          <span className="inline-block text-[10px] font-bold tabular-nums text-[#2E435B] dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2 py-0.5 rounded uppercase tracking-wider mb-0.5">
                            {f.id_referencia !== f.descripcion ? f.id_referencia : 'MANUAL'}
                          </span>
                          <span className="block text-sm font-bold text-slate-800 dark:text-white">
                            {f.descripcion}
                          </span>
                        </td>
                        <td className="p-4">
                          <div className="w-full bg-slate-200 dark:bg-slate-700 h-2 rounded-full overflow-hidden">
                            <div
                              className="bg-[#2E435B] h-full rounded-full transition-all duration-300"
                              style={{ width: `${Math.min(100, Math.max(3, pct))}%` }}
                            />
                          </div>
                        </td>
                        <td className="p-4 text-base font-bold tabular-nums text-[#1E293B] dark:text-slate-100 text-right">
                          {f.gramos} g
                        </td>
                        <td className="p-4 text-base font-bold tabular-nums text-slate-700 dark:text-slate-200 text-right">
                          {pct.toFixed(2)}%
                        </td>
                        <td className="p-4 text-right pr-6">
                          <div className="flex items-center justify-end gap-1.5">
                            <input
                              type="number"
                              placeholder="+g"
                              value={gramosExtra[f.id_referencia] || ''}
                              onChange={(e) =>
                                setGramosExtra((prev) => ({
                                  ...prev,
                                  [f.id_referencia]: e.target.value
                                }))
                              }
                              onKeyDown={(e) =>
                                e.key === 'Enter' && sumarGramosFila(f.id_referencia)
                              }
                              className="w-16 px-2 py-1.5 text-xs font-bold tabular-nums text-slate-800 dark:text-white bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-[#2E435B]"
                            />
                            <button
                              onClick={() => sumarGramosFila(f.id_referencia)}
                              disabled={
                                !gramosExtra[f.id_referencia] ||
                                Number(gramosExtra[f.id_referencia]) <= 0
                              }
                              className="p-1.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-[#1E293B] hover:text-white rounded-lg transition-colors disabled:opacity-40"
                              title="Sumar gramos a esta base"
                            >
                              <Plus size={15} strokeWidth={2.5} />
                            </button>
                            <button
                              onClick={() => eliminarFila(f.id_referencia)}
                              className="text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 p-1.5 rounded-lg transition-colors"
                              title="Eliminar fila"
                            >
                              <X size={15} strokeWidth={2.5} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="p-5 bg-slate-50 dark:bg-slate-800/60 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={() => guardarReceta(true)}
              disabled={isSearching || filasReceta.length === 0}
              className="flex-1 bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-50 text-[#1E293B] dark:text-slate-100 border border-slate-300 dark:border-slate-700 font-bold py-3.5 px-5 rounded-xl shadow-2xs transition-colors flex items-center justify-center gap-2.5 text-xs sm:text-sm uppercase tracking-wider cursor-pointer"
            >
              <Beaker size={18} />
              {isSearching
                ? 'GUARDANDO...'
                : 'GUARDAR COMO ENSAYO / PRUEBA RÁPIDA'}
            </button>

            <button
              type="button"
              onClick={() => guardarReceta(false)}
              disabled={isSearching || filasReceta.length === 0}
              className="flex-1 bg-[#1E293B] hover:bg-[#0F172A] disabled:bg-slate-300 text-white font-bold py-3.5 px-5 rounded-xl shadow-xs transition-colors flex items-center justify-center gap-2.5 text-xs sm:text-sm uppercase tracking-wider cursor-pointer"
            >
              <Save size={18} />
              {isSearching
                ? 'GUARDANDO FÓRMULA...'
                : 'GUARDAR Y DECLARAR MUESTRA FÍSICA (ETP)'}
            </button>
          </div>
        </div>

        {showOperarioModal && (
          <OperarioPasoDos
            colorBorradorId={savedColorId}
            onClose={() => {
              setShowOperarioModal(false);
              setShowFormulacion(false);
              setFilasReceta([]);
              handleBuscar();
            }}
            onGuardarExitoso={() => {
              alert('ETP enviada a revisión con éxito.');
              setShowOperarioModal(false);
              setShowFormulacion(false);
              setFilasReceta([]);
              handleBuscar();
            }}
          />
        )}
      </div>
    );
  }

  // ============================================================================
  // MODAL VISOR DE FICHA TÉCNICA COMPLETA + ENSAYO DE ESPECTROFOTOMETRÍA
  // ============================================================================
  const renderViewTechnicalSheetModal = () => {
    if (!showViewSheetModal || !fichaConsolidada) return null;

    const totalGramosMuestra = (fichaConsolidada.formulacion_pastas || []).reduce(
      (acc, it) => acc + (Number(it.gramos) || 0),
      0
    );

    return (
      <div className="fixed inset-0 z-[240] bg-slate-900/75 flex items-center justify-center p-2 sm:p-4 animate-in fade-in duration-150">
        <div className="bg-white dark:bg-[#111827] rounded-2xl w-full max-w-5xl max-h-[92vh] overflow-hidden shadow-xl border border-slate-200 dark:border-slate-800 flex flex-col">
          {/* Cabecera del Visor de Ficha Técnica */}
          <div className="px-5 py-4 bg-[#1E293B] text-white flex flex-wrap items-center justify-between gap-3 shrink-0 border-b border-[#D4AF37]/30">
            <div className="flex items-center gap-3.5 min-w-0">
              <img
                src="/cdi-logo.png"
                alt="CDI Exhibiciones"
                width="400"
                height="332"
                className="h-9 w-auto object-contain drop-shadow-sm shrink-0"
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-widest text-slate-300">
                    FICHA TÉCNICA OFICIAL DE COLOR (ETP)
                  </span>
                  <span className="px-2.5 py-0.5 rounded-md bg-[#2E435B] text-[#D4AF37] border border-[#D4AF37]/30 font-mono tabular-nums text-xs font-bold tracking-wider">
                    ID: {fichaConsolidada.id_ficha_tecnica}
                  </span>
                </div>
                <h3 className="font-bold text-base sm:text-xl text-white uppercase tracking-tight tabular-nums mt-0.5 truncate">
                  {fichaConsolidada.sistema_color}: {fichaConsolidada.codigo_color}
                  {fichaConsolidada.nombre_color &&
                  fichaConsolidada.nombre_color !== fichaConsolidada.codigo_color
                    ? ` — ${fichaConsolidada.nombre_color}`
                    : ''}
                </h3>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => openPrintConfigurator('label', fichaConsolidada)}
                className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-600 rounded-lg text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Printer size={14} /> Etiqueta 100×80
              </button>
              <button
                type="button"
                onClick={() => openPrintConfigurator('sheet', fichaConsolidada)}
                className="px-3.5 py-2 bg-[#2E435B] hover:bg-[#0F172A] text-white border border-[#D4AF37]/40 rounded-lg text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Printer size={14} /> Imprimir Ficha Técnica
              </button>
              <button
                type="button"
                onClick={() => setShowViewSheetModal(false)}
                className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white cursor-pointer transition-colors"
                title="Cerrar Ficha Técnica"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          {/* Cuerpo desplazable de la Ficha Técnica */}
          <div className="p-5 sm:p-6 overflow-y-auto space-y-5 flex-1 bg-[#F4F5F7] dark:bg-[#0B1120]">
            {/* Bloque Superior: Muestra + Ensayo Espectrofotometría + QR Oficial */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 bg-white dark:bg-[#111827] p-4 rounded-xl border border-slate-200 dark:border-slate-800 shadow-xs">
              {/* Identificación y Especificaciones */}
              <div className="lg:col-span-5 space-y-3">
                <div className="flex items-center gap-3.5">
                  <div
                    className="w-16 h-16 rounded-xl border-2 border-white shadow-sm ring-1 ring-slate-200 shrink-0"
                    style={{ backgroundColor: colorEncontrado?.color_hexadecimal || '#ccc' }}
                  />
                  <div>
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[#1E293B] dark:text-[#D4AF37] border border-slate-300 dark:border-slate-700 font-mono tabular-nums text-xs font-bold">
                      ID FICHA: {fichaConsolidada.id_ficha_tecnica}
                    </div>
                    <div className="text-xs font-semibold text-slate-500 uppercase mt-1">
                      Cliente: <span className="font-bold text-slate-900 dark:text-white">{fichaConsolidada.cliente}</span>
                    </div>
                    <div className="text-xs font-semibold text-[#065F46] dark:text-emerald-400">
                      Validado por: {fichaConsolidada.aprobado_por} ({fichaConsolidada.fecha_aprobacion})
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block">
                      Sistema Pintura
                    </span>
                    <strong className="text-slate-900 dark:text-white">
                      {fichaConsolidada.sistema_pintura}
                    </strong>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block">
                      Sustrato Muestra
                    </span>
                    <strong className="text-slate-900 dark:text-white">
                      {fichaConsolidada.sustrato_base}
                    </strong>
                  </div>
                  <div className="p-2.5 rounded-xl bg-[#FFFBEB] dark:bg-amber-950/30 border border-[#FDE68A] dark:border-amber-800/60">
                    <span className="text-[10px] font-bold uppercase text-[#92400E] dark:text-amber-300 block">
                      Acabado Producción
                    </span>
                    <strong className="text-[#92400E] dark:text-amber-200 tabular-nums">
                      {fichaConsolidada.acabado_produccion} ({fichaConsolidada.brillo}%)
                    </strong>
                  </div>
                  <div className="p-2.5 rounded-xl bg-[#ECFDF5] dark:bg-emerald-950/30 border border-[#A7F3D0] dark:border-emerald-800/60">
                    <span className="text-[10px] font-bold uppercase text-[#065F46] dark:text-emerald-300 block">
                      Resultado Espectro (ΔE)
                    </span>
                    <strong className="text-[#065F46] dark:text-emerald-200 tabular-nums">
                      {fichaConsolidada.tolerancia_delta_e}
                    </strong>
                  </div>
                </div>
              </div>

              {/* Evidencia Fotográfica del Ensayo de Espectrofotometría */}
              <div className="lg:col-span-4 flex flex-col justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    <Camera size={14} className="text-[#2E435B] dark:text-[#D4AF37]" /> Foto Ensayo Espectrofotometría
                  </span>
                  <span className="text-[10px] font-bold tabular-nums px-2 py-0.5 rounded-full bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0]">
                    {fichaConsolidada.tolerancia_delta_e}
                  </span>
                </div>

                {fichaConsolidada.imagen_muestra ? (
                  <div className="space-y-2">
                    <div
                      onClick={() => setShowSpectroLightbox(true)}
                      className="relative group cursor-pointer rounded-xl overflow-hidden border border-slate-300 dark:border-slate-700 bg-black h-40 flex items-center justify-center"
                      title="Haz clic para ver la foto del ensayo en tamaño completo"
                    >
                      <img
                        src={fichaConsolidada.imagen_muestra}
                        alt="Resultado Ensayo Espectrofotometría"
                        className="w-full h-full object-contain group-hover:scale-105 transition-transform duration-200"
                      />
                      <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                        <span className="px-3 py-1.5 rounded-lg bg-white text-slate-900 font-bold text-xs flex items-center gap-1.5 shadow">
                          <Maximize2 size={14} /> Ampliar Foto
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setShowSpectroLightbox(true)}
                        className="text-[11px] font-semibold text-[#2E435B] dark:text-[#D4AF37] hover:underline cursor-pointer"
                      >
                        🔍 Ver pantalla completa
                      </button>
                      <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-[#1E293B] cursor-pointer">
                        {isUploadingSpectroPhoto ? 'Guardando...' : '📷 Cambiar foto'}
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleQuickSpectroPhotoUpload}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </div>
                ) : (
                  <label className="flex flex-col items-center justify-center h-40 border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-900 hover:bg-slate-50 transition-colors cursor-pointer p-4 text-center">
                    <Camera size={26} className="text-slate-400 mb-1.5" />
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                      {isUploadingSpectroPhoto
                        ? 'Subiendo foto del espectrofotómetro...'
                        : 'Sin foto inicial registrada'}
                    </span>
                    <span className="text-[11px] font-medium text-[#2E435B] dark:text-slate-400 mt-1">
                      Haz clic aquí para adjuntar la foto del resultado del ensayo (ΔE)
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleQuickSpectroPhotoUpload}
                      className="hidden"
                    />
                  </label>
                )}
              </div>

              {/* Código QR Oficial */}
              <div className="lg:col-span-3 flex flex-col items-center justify-center p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-center">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Código QR Oficial
                </span>
                <div className="bg-white p-2 rounded-xl border border-slate-200 shadow-2xs">
                  <ColorQRCodeSVG value={qrPayloadActual} size={112} />
                </div>
                <span className="text-[10px] font-mono tabular-nums font-bold text-slate-600 dark:text-slate-300 mt-1.5">
                  {fichaConsolidada.id_ficha_tecnica}
                </span>
              </div>
            </div>

            {/* 1. Tabla de Formulación Gravimétrica */}
            <div className="bg-white dark:bg-[#111827] rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-xs">
              <div className="px-4 py-3 bg-[#1E293B] text-white border-b border-[#D4AF37]/30 flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider tabular-nums">
                  1. Formulación de Pastas / Bases PPG (Muestra: {totalGramosMuestra.toFixed(1)} g)
                </span>
                <span className="text-xs font-semibold tabular-nums text-[#D4AF37]">
                  {fichaConsolidada.formulacion_pastas.length} componentes
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700">
                      <th className="p-3 font-bold uppercase text-slate-500">Código</th>
                      <th className="p-3 font-bold uppercase text-slate-500">Pasta / Base PPG</th>
                      <th className="p-3 font-bold uppercase text-slate-500 text-right">Gramos</th>
                      <th className="p-3 font-bold uppercase text-slate-500 text-right">% Fórmula</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fichaConsolidada.formulacion_pastas.map((it, idx) => (
                      <tr
                        key={idx}
                        className="border-b border-slate-100 dark:border-slate-800 hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                      >
                        <td className="p-3 font-mono tabular-nums font-bold text-[#2E435B] dark:text-[#D4AF37]">
                          {it.codigo}
                        </td>
                        <td className="p-3 font-semibold text-slate-800 dark:text-white">
                          {it.nombre}
                        </td>
                        <td className="p-3 font-bold tabular-nums text-right text-[#1E293B] dark:text-slate-100">
                          {it.gramos} g
                        </td>
                        <td className="p-3 font-bold tabular-nums text-right text-slate-700 dark:text-slate-200">
                          {it.porcentaje}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 2. Parámetros de Mezcla y Cabina + 3. Procedimiento de Aplicación */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-white dark:bg-[#111827] p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3 shadow-xs">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-2">
                  2. Parámetros de Mezcla y Cabina de Aplicación
                </h4>
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block">
                      Catalizador
                    </span>
                    <strong className="text-slate-800 dark:text-white tabular-nums">
                      {fichaConsolidada.catalizador}
                    </strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block">
                      Disolvente / Dilución
                    </span>
                    <strong className="text-slate-800 dark:text-white tabular-nums">
                      {fichaConsolidada.disolvente}
                    </strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block">
                      Viscosidad (Copa Ford #4)
                    </span>
                    <strong className="text-slate-800 dark:text-white tabular-nums">
                      {fichaConsolidada.viscosidad}
                    </strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block">
                      Presión de Aire
                    </span>
                    <strong className="text-slate-800 dark:text-white tabular-nums">
                      {fichaConsolidada.presion}
                    </strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block">
                      Boquilla / Pico
                    </span>
                    <strong className="text-slate-800 dark:text-white tabular-nums">
                      {fichaConsolidada.boquilla}
                    </strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block">
                      Número de Manos
                    </span>
                    <strong className="text-slate-800 dark:text-white tabular-nums">
                      {fichaConsolidada.manos}
                    </strong>
                  </div>
                </div>
              </div>

              <div className="bg-white dark:bg-[#111827] p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2.5 shadow-xs">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-2">
                  3. Procedimiento Operativo de Aplicación en Planta
                </h4>
                <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700 text-xs">
                  <strong className="text-[#2E435B] dark:text-[#D4AF37] block">
                    Paso 1 — Preparación del Sustrato ({fichaConsolidada.sustrato_base}):
                  </strong>
                  <span className="text-slate-700 dark:text-slate-200">
                    {fichaConsolidada.preparacion}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700 text-xs">
                  <strong className="text-[#2E435B] dark:text-[#D4AF37] block">
                    Paso 2 — Aplicación de Base / Fondo:
                  </strong>
                  <span className="text-slate-700 dark:text-slate-200">
                    {fichaConsolidada.fondo}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700 text-xs">
                  <strong className="text-[#2E435B] dark:text-[#D4AF37] block">
                    Paso 3 — Aplicación de Color ({fichaConsolidada.sistema_pintura}):
                  </strong>
                  <span className="text-slate-700 dark:text-slate-200">
                    {fichaConsolidada.color}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700 text-xs">
                  <strong className="text-[#2E435B] dark:text-[#D4AF37] block">
                    Paso 4 — Acabado Final ({fichaConsolidada.acabado_produccion} -{' '}
                    {fichaConsolidada.brillo}%):
                  </strong>
                  <span className="text-slate-700 dark:text-slate-200">
                    {fichaConsolidada.acabado}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderSpectroLightbox = () => {
    if (!showSpectroLightbox || !fichaConsolidada?.imagen_muestra) return null;
    return (
      <div
        onClick={() => setShowSpectroLightbox(false)}
        className="fixed inset-0 z-[280] bg-slate-900/90 flex flex-col items-center justify-center p-4 cursor-zoom-out"
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="max-w-4xl w-full bg-[#111827] rounded-2xl overflow-hidden border border-slate-700 shadow-2xl"
        >
          <div className="px-5 py-3.5 bg-[#1E293B] text-white flex items-center justify-between border-b border-[#D4AF37]/30">
            <div>
              <span className="text-[10px] font-semibold uppercase tracking-widest text-[#D4AF37] block tabular-nums">
                EVIDENCIA COLORIMÉTRICA • ID FICHA: {fichaConsolidada.id_ficha_tecnica}
              </span>
              <h4 className="font-bold text-sm sm:text-base text-white uppercase tabular-nums">
                {fichaConsolidada.sistema_color} {fichaConsolidada.codigo_color} — Resultado:{' '}
                {fichaConsolidada.tolerancia_delta_e}
              </h4>
            </div>
            <button
              type="button"
              onClick={() => setShowSpectroLightbox(false)}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white cursor-pointer"
            >
              <X size={18} />
            </button>
          </div>
          <div className="p-4 bg-black flex items-center justify-center max-h-[78vh] overflow-auto">
            <img
              src={fichaConsolidada.imagen_muestra}
              alt="Resultado Ensayo Espectrofotometría"
              className="max-w-full max-h-[72vh] object-contain rounded-xl"
            />
          </div>
        </div>
      </div>
    );
  };

  // ============================================================================
  // VISTA B: FICHA TÉCNICA DEDICADA (SEPARADA ABSOLUTAMENTE DEL BUSCADOR)
  // ============================================================================
  if (colorEncontrado && fichaConsolidada) {
    return (
      <div className="max-w-6xl mx-auto space-y-5 animate-fade-in pb-10 relative">
        {renderSecurityModal()}
        {renderPrintConfigModal()}
        {renderViewTechnicalSheetModal()}
        {renderSpectroLightbox()}

        {/* BARRA SUPERIOR DE NAVEGACIÓN + BOTONERA DE ACCIONES */}
        <div className="bg-white dark:bg-[#111827] px-5 py-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
          {/* Izquierda: Botón de Regreso a Búsqueda/Catálogo + Título del Color */}
          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={() => {
                setSelectedColor(null);
                setColorEncontrado(null);
                setShowEtpModal(false);
                if (cameFromCatalog) {
                  openCatalog();
                } else {
                  setSearchFeedback('');
                  setCurrentView('inicio');
                }
              }}
              className="flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-200 bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 transition-colors cursor-pointer shadow-2xs"
            >
              <ArrowLeft size={16} />
              <span>{cameFromCatalog ? 'Volver al Catálogo' : 'Volver al Buscador'}</span>
            </button>

            <div className="h-6 w-px bg-slate-200 dark:bg-slate-700 hidden sm:block" />

            <img
              src="/cdi-logo.png"
              alt="CDI Exhibiciones"
              width="400"
              height="332"
              className="h-10 w-auto object-contain drop-shadow-sm shrink-0 hidden sm:block"
            />

            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-bold uppercase tracking-widest text-[#2E435B] dark:text-slate-300">
                  {fichaConsolidada.sistema_color}
                </span>
                <span
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums font-bold uppercase bg-[#1E293B] text-[#D4AF37] border border-[#D4AF37]/30"
                  title="Identificador único de la Ficha Técnica de Color"
                >
                  ID FICHA: {fichaConsolidada.id_ficha_tecnica}
                </span>
                {fichaConsolidada.es_ensayo && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold uppercase bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700">
                    Ensayo / Prueba
                  </span>
                )}
                {colorEncontrado.estado_aprobacion === 'aprobado_produccion' ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold uppercase bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0]">
                    <ShieldCheck size={12} /> Ficha Oficial Aprobada
                  </span>
                ) : colorEncontrado.estado_aprobacion === 'pendiente_revision' ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold uppercase bg-[#FFFBEB] text-[#92400E] border border-[#FDE68A]">
                    Pendiente Revisión
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold uppercase bg-slate-100 text-slate-700 border border-slate-300">
                    Borrador
                  </span>
                )}
              </div>
              <h2 className="text-xl sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white uppercase tracking-tight">
                {fichaConsolidada.codigo_color}
                {fichaConsolidada.nombre_color &&
                fichaConsolidada.nombre_color !== fichaConsolidada.codigo_color
                  ? ` — ${fichaConsolidada.nombre_color}`
                  : ''}
              </h2>
            </div>
          </div>

          {/* Derecha: BOTONERA CON IMPRESIÓN CONFIGURABLE + VER FICHA TÉCNICA + MODIFICACIÓN Y BORRADO CON CLAVE */}
          <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto justify-end">
            {/* 1. IMPRIMIR ETIQUETA DE MUESTRA */}
            <button
              onClick={() => openPrintConfigurator('label', fichaConsolidada)}
              className="px-3.5 py-2 bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
              title="Seleccionar tamaño de etiqueta (100x80mm, térmica, etc.), ajustar escala e imprimir etiqueta de muestra"
            >
              <Printer size={15} /> Imprimir Etiqueta
            </button>

            {/* 2. VER FICHA TÉCNICA COMPLETA */}
            <button
              onClick={() => setShowViewSheetModal(true)}
              className="px-3.5 py-2 bg-[#2E435B] hover:bg-[#1E293B] text-white rounded-lg text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
              title="Ver Ficha Técnica completa con su ID y la foto del resultado del ensayo de espectrofotometría"
            >
              <Eye size={15} /> Ver Ficha Técnica
            </button>

            {/* 3. IMPRIMIR FICHA TÉCNICA */}
            <button
              onClick={() => openPrintConfigurator('sheet', fichaConsolidada)}
              className="px-3.5 py-2 bg-[#1E293B] hover:bg-[#0F172A] text-white rounded-lg text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
              title="Seleccionar tipo de hoja, formato y escala para imprimir la Ficha Técnica Completa"
            >
              <Printer size={15} /> Imprimir Ficha
            </button>

            {/* 4. MODIFICAR FÓRMULA */}
            <button
              onClick={() => requestProtectedAction('EDIT_ETP', colorEncontrado)}
              className="px-3.5 py-2 bg-[#FFFBEB] hover:bg-amber-100/80 text-[#92400E] border border-[#FDE68A] rounded-lg text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5 transition-colors cursor-pointer"
              title="Modificar especificaciones o fórmula (Requiere clave de Supervisor de Pintura Líquida o Administrador)"
            >
              <Edit3 size={15} /> Modificar Fórmula
            </button>

            {/* 5. ELIMINAR COLOR / LIMPIAR PRUEBA */}
            <button
              onClick={() => requestProtectedAction('DELETE_COLOR', colorEncontrado)}
              className="px-3 py-2 bg-[#FEF2F2] hover:bg-red-600 text-[#991B1B] hover:text-white border border-[#FECACA] rounded-lg text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5 transition-colors cursor-pointer"
              title="Eliminar este color o ensayo de prueba (Requiere clave de Supervisor de Pintura Líquida o Administrador)"
            >
              <Trash2 size={15} /> Eliminar
            </button>
          </div>
        </div>

        {/* BLOQUE LIMPIO DE RESUMEN CONSOLIDADO (6 TARJETAS EN UN RENGLÓN + BANNER COMPACTO) */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-4 space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            <div className="bg-slate-50 dark:bg-slate-800/80 p-3 rounded-xl border border-slate-200/80 dark:border-slate-700">
              <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">
                Cliente
              </span>
              <span
                className="text-xs sm:text-sm font-black text-slate-800 dark:text-white mt-0.5 block truncate"
                title={fichaConsolidada.cliente}
              >
                {fichaConsolidada.cliente}
              </span>
            </div>

            <div className="bg-slate-50 dark:bg-slate-800/80 p-3 rounded-xl border border-slate-200/80 dark:border-slate-700">
              <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">
                Sistema
              </span>
              <span className="text-xs sm:text-sm font-black text-indigo-700 dark:text-indigo-400 mt-0.5 block truncate">
                {fichaConsolidada.sistema_pintura}
              </span>
            </div>

            <div className="bg-slate-50 dark:bg-slate-800/80 p-3 rounded-xl border border-slate-200/80 dark:border-slate-700">
              <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">
                Sustrato
              </span>
              <span className="text-xs sm:text-sm font-black text-slate-800 dark:text-white mt-0.5 block truncate">
                {fichaConsolidada.sustrato_base}
              </span>
            </div>

            <div className="bg-amber-50/90 dark:bg-amber-950/30 p-3 rounded-xl border border-amber-300 dark:border-amber-800">
              <span className="text-[10px] font-black uppercase tracking-wider text-amber-800 dark:text-amber-400 block">
                Acabado Producción
              </span>
              <span className="text-xs sm:text-sm font-black text-amber-950 dark:text-amber-200 mt-0.5 block truncate">
                {fichaConsolidada.acabado_produccion} ({fichaConsolidada.brillo}%)
              </span>
            </div>

            <div className="bg-sky-50/90 dark:bg-sky-950/30 p-3 rounded-xl border border-sky-200 dark:border-sky-800">
              <span className="text-[10px] font-black uppercase tracking-wider text-sky-700 dark:text-sky-400 block">
                Muestra Física
              </span>
              <span className="text-xs font-black text-sky-950 dark:text-sky-200 mt-0.5 block truncate">
                ✨ BRILLANTE (Sellado)
              </span>
            </div>

            <div className="bg-slate-50 dark:bg-slate-800/80 p-3 rounded-xl border border-slate-200/80 dark:border-slate-700">
              <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">
                Validación
              </span>
              <span className="text-xs font-black text-emerald-700 dark:text-emerald-400 mt-0.5 block truncate">
                {fichaConsolidada.aprobado_por}
              </span>
              <span className="text-[10px] font-bold text-slate-400 block">
                {fichaConsolidada.fecha_aprobacion}
              </span>
            </div>
          </div>

          {fichaConsolidada.notas_ensayo && (
            <div className="px-3.5 py-2 bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 rounded-xl text-xs font-bold text-purple-900 dark:text-purple-200">
              🧪 <strong>Notas de Ensayo:</strong> {fichaConsolidada.notas_ensayo}
            </div>
          )}

          {/* Banner sutil de Norma de Laboratorio CDI */}
          <div className="px-3.5 py-2 bg-amber-50/80 border border-amber-200 rounded-xl flex items-center gap-2 text-[11px] text-amber-900">
            <AlertTriangle size={14} className="text-amber-600 shrink-0" />
            <span>
              <strong>NORMA DE LABORATORIO CDI:</strong> Muestra física sellada en{' '}
              <strong>ACABADO BRILLANTE</strong> para lectura en Espectrofotómetro. En planta
              aplicar estrictamente según{' '}
              <strong>
                Acabado de Producción ({fichaConsolidada.acabado_produccion} -{' '}
                {fichaConsolidada.brillo}%)
              </strong>
              .
            </span>
          </div>
        </div>

        {/* GRID PRINCIPAL: IZQUIERDA (MUESTRA + QR COMPACTO) | DERECHA (FÓRMULA Y CALCULADORA) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          {/* Columna Izquierda Compacta: Muestra de Color + Ensayo Espectrofotometría + Código QR */}
          <div className="lg:col-span-3">
            <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm h-full flex flex-col items-center justify-between text-center space-y-3.5">
              <div className="flex flex-col items-center space-y-2 pt-1 w-full">
                <div
                  className="w-20 h-20 rounded-2xl shadow-md border-4 border-white ring-1 ring-slate-200"
                  style={{ backgroundColor: colorEncontrado.color_hexadecimal || '#ccc' }}
                />
                <div>
                  <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest block">
                    {fichaConsolidada.sistema_color}
                  </span>
                  <h3 className="text-lg font-black text-slate-900 dark:text-white uppercase tracking-tight">
                    {fichaConsolidada.codigo_color}
                  </h3>
                  <span className="inline-block mt-1 px-2 py-0.5 rounded bg-slate-900 text-amber-300 font-mono text-[10px] font-black">
                    ID: {fichaConsolidada.id_ficha_tecnica}
                  </span>
                </div>
              </div>

              {/* Evidencia Fotográfica del Resultado del Ensayo de Espectrofotometría */}
              <div className="w-full bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl border border-slate-200 dark:border-slate-700 text-left space-y-2">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1">
                    <Camera size={12} className="text-indigo-600 shrink-0" /> Ensayo Espectro
                  </span>
                  <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                    {fichaConsolidada.tolerancia_delta_e}
                  </span>
                </div>

                {fichaConsolidada.imagen_muestra ? (
                  <div className="space-y-1.5">
                    <div
                      onClick={() => setShowSpectroLightbox(true)}
                      className="relative group cursor-pointer rounded-lg overflow-hidden border border-slate-300 dark:border-slate-600 bg-black h-28 flex items-center justify-center"
                      title="Haz clic para ver la foto del resultado de espectrofotometría en pantalla completa"
                    >
                      <img
                        src={fichaConsolidada.imagen_muestra}
                        alt="Resultado Ensayo Espectrofotometría"
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                      />
                      <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                        <span className="px-2 py-1 rounded bg-white text-slate-900 font-black text-[10px] flex items-center gap-1">
                          <Maximize2 size={12} /> Ver Foto
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-[10px] font-black">
                      <button
                        type="button"
                        onClick={() => setShowSpectroLightbox(true)}
                        className="text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                      >
                        🔍 Ampliar
                      </button>
                      <label className="text-slate-500 hover:text-indigo-600 cursor-pointer">
                        {isUploadingSpectroPhoto ? 'Subiendo...' : '📷 Actualizar'}
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleQuickSpectroPhotoUpload}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </div>
                ) : (
                  <label className="flex flex-col items-center justify-center h-24 border-2 border-dashed border-indigo-300 dark:border-indigo-700 rounded-lg bg-white dark:bg-slate-900 hover:bg-indigo-50/40 transition-colors cursor-pointer p-2 text-center">
                    <Camera size={18} className="text-indigo-500 mb-1" />
                    <span className="text-[10px] font-black text-slate-700 dark:text-slate-200 leading-tight">
                      {isUploadingSpectroPhoto ? 'Guardando foto...' : 'Adjuntar Foto Ensayo ΔE'}
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleQuickSpectroPhotoUpload}
                      className="hidden"
                    />
                  </label>
                )}
              </div>

              <div className="w-full bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl border border-slate-200 dark:border-slate-700 flex flex-col items-center space-y-1.5">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                  Código QR Oficial
                </span>
                <div className="bg-white p-1.5 rounded-xl border border-slate-200 shadow-2xs">
                  <ColorQRCodeSVG value={qrPayloadActual} size={102} />
                </div>
              </div>
            </div>
          </div>

          {/* Columna Derecha: Tabla de Fórmula (Pastas/Bases) y Calculadora de Lote */}
          <div className="lg:col-span-9">
            <div className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden h-full flex flex-col">
              {/* Cabecera unificada de la tabla con la calculadora de lote */}
              <div className="px-6 py-4 bg-[#1E293B] border-b border-[#D4AF37]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-white">
                <div className="flex items-center gap-2.5">
                  <CheckCircle2 size={20} className="text-[#D4AF37] shrink-0" />
                  <div>
                    <h3 className="font-bold text-sm sm:text-base uppercase tracking-wider">
                      FÓRMULA DE ENTONACIÓN (PASTAS / BASES)
                    </h3>
                  </div>
                </div>

                <div className="flex items-center gap-2 bg-slate-800 px-3 py-1.5 rounded-xl border border-slate-700">
                  <span className="text-xs font-semibold text-slate-300">⚖️ Preparar Lote:</span>
                  <input
                    type="number"
                    value={targetGramos}
                    onChange={(e) => setTargetGramos(e.target.value)}
                    placeholder="Ej. 1000"
                    className="w-24 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1 text-right font-bold tabular-nums text-[#D4AF37] text-xs focus:ring-2 focus:ring-[#D4AF37]/40 outline-none"
                  />
                  <span className="text-xs font-bold text-slate-400">g</span>
                </div>
              </div>

              <div className="p-0 flex-1 overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[480px]">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                      <th className="p-4 pl-6 text-xs font-bold text-slate-500 uppercase tracking-wider">
                        Código / Pasta o Base PPG
                      </th>
                      <th className="p-4 text-xs font-bold text-slate-500 uppercase tracking-wider w-44">
                        Proporción
                      </th>
                      <th className="p-4 text-xs font-bold text-slate-500 uppercase tracking-wider text-center tabular-nums">
                        {targetGramos > 0 ? `Gramos Lote (${targetGramos}g)` : 'Gramos Muestra'}
                      </th>
                      <th className="p-4 pr-6 text-xs font-bold text-slate-500 uppercase tracking-wider text-right">
                        % Fórmula
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {fichaConsolidada.formulacion_pastas.map((item, idx) => (
                      <tr
                        key={idx}
                        className="border-b border-slate-100 dark:border-slate-800 hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="p-4 pl-6">
                          <span className="inline-block text-[10px] font-bold tabular-nums text-[#2E435B] dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2 py-0.5 rounded uppercase tracking-wider mb-0.5">
                            {item.codigo !== item.nombre ? item.codigo : 'BASE / TINTA'}
                          </span>
                          <span className="block text-sm font-bold text-slate-800 dark:text-white">
                            {item.nombre}
                          </span>
                        </td>
                        <td className="p-4">
                          <div className="w-full bg-slate-200 dark:bg-slate-700 h-2 rounded-full overflow-hidden">
                            <div
                              className="bg-[#2E435B] h-full rounded-full"
                              style={{
                                width: `${Math.min(
                                  100,
                                  Math.max(4, Number(item.porcentaje) || 0)
                                )}%`
                              }}
                            />
                          </div>
                        </td>
                        <td className="p-4 text-center">
                          <span className="text-sm font-bold tabular-nums text-[#1E293B] dark:text-slate-100 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-1 rounded-lg inline-block">
                            {item.gramos} g
                          </span>
                        </td>
                        <td className="p-4 pr-6 text-right tabular-nums">
                          <span className="text-base font-bold text-slate-800 dark:text-white">
                            {item.porcentaje}
                          </span>
                          <span className="text-xs font-bold text-slate-400 ml-0.5">%</span>
                        </td>
                      </tr>
                    ))}
                    {fichaConsolidada.formulacion_pastas.length === 0 && (
                      <tr>
                        <td
                          colSpan={4}
                          className="p-12 text-center text-sm font-bold text-slate-400"
                        >
                          Sin componentes registrados en esta fórmula.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Pie sutil con opción de modificar pesaje en balanza (Protegido con Clave) */}
              <div className="px-6 py-3 bg-slate-50 dark:bg-slate-800/40 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
                <span className="tabular-nums">
                  Total componentes:{' '}
                  <strong className="text-slate-700 dark:text-slate-200">
                    {fichaConsolidada.formulacion_pastas.length} pastas/bases
                  </strong>
                </span>
                <button
                  onClick={() => requestProtectedAction('EDIT_BALANZA', colorEncontrado)}
                  className="text-[#2E435B] hover:text-[#1E293B] dark:text-[#D4AF37] font-bold uppercase tracking-wider text-[11px] cursor-pointer"
                >
                  ⚖️ Ajustar Pesaje en Balanza (Clave Supervisor)
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Modal de Edición de Ficha Técnica Completa (EtpCopilotForm) */}
        {showEtpModal && (
          <div className="fixed inset-0 bg-slate-900/75 z-[150] flex items-center justify-center p-2 md:p-4">
            <div className="w-full max-w-6xl max-h-[92vh] overflow-hidden flex flex-col bg-white dark:bg-[#111827] rounded-2xl relative shadow-xl border border-slate-200 dark:border-slate-800">
              <div className="px-5 py-3.5 bg-[#1E293B] border-b border-[#D4AF37]/30 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => {
                      setShowEtpModal(false);
                      setEtpPreAuthorized(false);
                    }}
                    className="flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold uppercase tracking-wider text-slate-200 hover:text-white bg-slate-800 hover:bg-slate-700 border border-slate-700 transition-colors cursor-pointer"
                  >
                    <ArrowLeft size={16} />
                    <span>Volver a la Ficha</span>
                  </button>
                  <img
                    src="/cdi-logo.png"
                    alt="CDI Exhibiciones"
                    width="400"
                    height="332"
                    className="h-9 w-auto object-contain drop-shadow-sm hidden sm:block"
                  />
                </div>

                <div className="hidden sm:flex items-center gap-2 text-xs font-bold text-slate-300 tabular-nums">
                  <span>{savedColorData?.sistema_color || sistemaColor}</span>
                  <ChevronRight size={14} />
                  <span className="text-[#D4AF37] font-bold">
                    {savedColorData?.codigo_objetivo || codigoObjetivo}
                  </span>
                </div>

                <button
                  onClick={() => {
                    setShowEtpModal(false);
                    setEtpPreAuthorized(false);
                  }}
                  className="p-2 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white rounded-lg transition-colors cursor-pointer"
                  title="Cerrar Editor"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-2 sm:p-4 custom-scrollbar">
                <EtpCopilotForm
                  colorId={savedColorId}
                  initialData={savedColorData}
                  supervisorProfile={supervisorProfile}
                  isSupervisorView={false}
                  preAuthorizedBySupervisor={etpPreAuthorized}
                  onRequestPrintConfig={(mode, customData) =>
                    openPrintConfigurator(mode, customData)
                  }
                  onCancel={() => {
                    setShowEtpModal(false);
                    setEtpPreAuthorized(false);
                  }}
                  onSave={(savedPayload) => {
                    setShowEtpModal(false);
                    setEtpPreAuthorized(false);
                    if (savedPayload && savedColorId) {
                      const merged = {
                        ...(colorEncontrado || savedColorData || {}),
                        ...savedPayload,
                        id: savedColorId
                      };
                      colorDetailCacheRef.current.set(savedColorId, {
                        color: merged,
                        receta: recetaExistente || []
                      });
                      setColorEncontrado(merged);
                      setSelectedColor(merged);
                      setSavedColorData(merged);
                      setCatalogColors((prev) =>
                        prev.map((c) =>
                          c.id === savedColorId
                            ? normalizeLightCatalogRow({
                                ...c,
                                sistema_color: merged.sistema_color || c.sistema_color,
                                codigo_objetivo: merged.codigo_objetivo || c.codigo_objetivo,
                                estado_aprobacion: merged.estado_aprobacion || c.estado_aprobacion,
                                proc_cliente: merged.procedimiento_preparacion?.cliente,
                                proc_acabado: merged.procedimiento_preparacion?.acabado_produccion,
                                proc_es_ensayo: merged.procedimiento_preparacion?.es_ensayo,
                                proc_id_ficha: merged.procedimiento_preparacion?.id_ficha_tecnica
                              })
                            : c
                        )
                      );
                    } else {
                      colorDetailCacheRef.current.delete(savedColorId);
                      catalogLastFetchRef.current = 0;
                      handleBuscar();
                    }
                  }}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ============================================================================
  // VISTA C: PANTALLA PRINCIPAL DE SC COLOR (BUSCADOR, ENSAYOS Y CATÁLOGO)
  // ============================================================================
  return (
    <div className="max-w-5xl mx-auto space-y-6 animate-fade-in pb-12 relative">
      {renderSecurityModal()}
      {renderPrintConfigModal()}

      {/* Cabecera Principal con Botón Restaurado "VOLVER A INICIO" */}
      <div className="bg-white dark:bg-[#111827] p-5 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div className="flex items-center gap-4">
          {onClose && (
            <button
              onClick={onClose}
              className="flex items-center gap-2 px-3.5 py-2.5 bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded-lg font-semibold text-xs uppercase tracking-wider transition-colors shadow-2xs cursor-pointer shrink-0"
              title="Salir al menú principal de la aplicación"
            >
              <ArrowLeft size={16} strokeWidth={2.2} />
              <span>Volver a Inicio</span>
            </button>
          )}
          <img
            src="/cdi-logo.png"
            alt="CDI Exhibiciones"
            width="400"
            height="332"
            className="h-11 w-auto object-contain drop-shadow-sm shrink-0 hidden sm:block"
          />
          <div>
            <span className="text-[10px] font-semibold uppercase tracking-widest px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-[#2E435B] dark:text-slate-300 border border-slate-200 dark:border-slate-700">
              Laboratorio de Colorimetría Industrial
            </span>
            <h1 className="text-xl md:text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-1">
              SC COLOR • Entonación y Fichas Técnicas
            </h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 self-stretch md:self-auto">
          <button
            onClick={() => {
              setIsEnsayoMode(true);
              setNotasEnsayo('');
              setFilasReceta([]);
              if (!codigoObjetivo.trim()) {
                setCodigoObjetivo(
                  `ENSAYO-${new Date().toISOString().slice(5, 10).replace('-', '')}`
                );
              }
              setColorEncontrado(null);
              setShowFormulacion(true);
            }}
            className="bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 text-[#1E293B] dark:text-slate-100 border border-slate-300 dark:border-slate-700 px-4 py-2.5 rounded-lg font-semibold text-xs uppercase tracking-wider shadow-2xs flex items-center gap-2 justify-center transition-colors cursor-pointer"
            title="Iniciar un ensayo o prueba de colorimetría en laboratorio"
          >
            <Beaker size={16} className="text-[#2E435B] dark:text-[#D4AF37]" /> Modo Ensayo
          </button>

          <button
            onClick={openCatalog}
            className="bg-[#1E293B] hover:bg-[#0F172A] text-white px-4 py-2.5 rounded-lg font-semibold text-xs uppercase tracking-wider shadow-xs flex items-center gap-2 justify-center transition-colors cursor-pointer"
          >
            <Palette size={16} /> Catálogo de Colores
          </button>
        </div>
      </div>

      {/* Buscador Limpio de Fórmulas */}
      <div className="bg-white dark:bg-[#111827] p-6 md:p-7 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
          <div className="col-span-12 md:col-span-4">
            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider mb-2">
              Sistema / Carta de Color
            </label>
            <div className="relative">
              <select
                value={sistemaColor}
                onChange={(e) => setSistemaColor(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white text-sm font-bold px-4 py-3 rounded-lg focus:outline-none focus:border-[#2E435B] focus:ring-2 focus:ring-[#D4AF37]/30 appearance-none transition-colors cursor-pointer"
              >
                <option value="PANTONE">PANTONE</option>
                <option value="RAL">RAL</option>
                <option value="SHERWIN WILLIAMS">SHERWIN WILLIAMS</option>
                <option value="PINTUCO">PINTUCO</option>
                <option value="CDI ESPECIAL">CDI ESPECIAL / CLIENTE</option>
                <option value="OTROS">OTROS</option>
              </select>
              <div className="absolute inset-y-0 right-4 flex items-center pointer-events-none text-slate-400">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </div>
            </div>
          </div>
          <div className="col-span-12 md:col-span-5 relative" ref={searchDropdownRef}>
            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider mb-2">
              Código de Fórmula o Nombre del Color
            </label>
            <input
              type="text"
              value={codigoObjetivo}
              onChange={(e) => {
                setCodigoObjetivo(e.target.value.toUpperCase());
                setShowSearchDropdown(true);
              }}
              onFocus={() => setShowSearchDropdown(true)}
              placeholder="Ej. 840, ECO-840, 7005 C, BLANCO NIEVE..."
              className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white text-sm font-bold tabular-nums px-4 py-3 rounded-lg focus:outline-none focus:border-[#2E435B] focus:ring-2 focus:ring-[#D4AF37]/30 transition-colors uppercase placeholder:font-normal placeholder:text-slate-400"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setShowSearchDropdown(false);
                  handleBuscar();
                }
              }}
            />

            {showSearchDropdown && sugerenciasBusqueda.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl z-50 max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                <div className="px-3 py-1.5 bg-slate-50 dark:bg-slate-800 text-[10px] font-bold uppercase text-slate-500 tracking-wider">
                  Coincidencias encontradas ({sugerenciasBusqueda.length})
                </div>
                {sugerenciasBusqueda.map((sug, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      if (sug.source === 'catalogo' && sug.colorItem) {
                        setShowSearchDropdown(false);
                        handleSelectFromCatalog(sug.colorItem);
                        return;
                      }
                      const selCode = sug.codigo || sug.descripcion;
                      setCodigoObjetivo(selCode);
                      setShowSearchDropdown(false);
                      handleBuscar(selCode);
                    }}
                    className="w-full px-4 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <div className="truncate">
                      <span className="font-mono tabular-nums font-bold text-[#2E435B] dark:text-[#D4AF37] text-xs sm:text-sm mr-2">
                        {sug.codigo || 'S/C'}
                      </span>
                      <span className="text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200">
                        {sug.descripcion}
                      </span>
                    </div>
                    <span className="text-[10px] font-bold uppercase text-slate-400 shrink-0">
                      {sug.source === 'catalogo' ? 'Receta' : 'Almacén'}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="col-span-12 md:col-span-3 flex gap-2">
            <button
              id="btn-buscar-receta"
              onClick={() => handleBuscar()}
              disabled={isSearching || !codigoObjetivo}
              className="flex-1 bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 font-semibold py-3 px-4 rounded-lg shadow-2xs transition-colors flex items-center justify-center gap-2 h-[46px] text-xs uppercase tracking-wider cursor-pointer"
              title="Buscar Receta"
            >
              {isSearching ? (
                <div className="w-4 h-4 border-2 border-slate-400 border-t-slate-800 rounded-full animate-spin" />
              ) : (
                <>
                  <Search size={16} strokeWidth={2.2} /> Buscar
                </>
              )}
            </button>
            <button
              onClick={() => {
                setIsEnsayoMode(false);
                setNotasEnsayo('');
                setFilasReceta([]);
                setShowFormulacion(true);
                setColorEncontrado(null);
              }}
              className="bg-[#1E293B] hover:bg-[#0F172A] text-white font-semibold py-3 px-4 rounded-lg shadow-xs transition-colors flex items-center justify-center gap-1.5 h-[46px] text-xs uppercase tracking-wider cursor-pointer"
              title="Nueva Formulación"
            >
              <Plus size={16} strokeWidth={2.5} /> Nuevo
            </button>
          </div>
        </div>
      </div>

      {searchFeedback && (
        <div className="animate-fade-in text-center">
          <span className="inline-block px-4 py-1.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 font-semibold text-xs rounded-full tracking-wider">
            {searchFeedback}
          </span>
        </div>
      )}

      {/* Resultado cuando un código buscado NO existe */}
      {colorEncontrado === false && (
        <div className="animate-slide-up">
          <div className="bg-[#FFFBEB] dark:bg-amber-950/20 border border-[#FDE68A] dark:border-amber-800/60 rounded-2xl p-8 md:p-10 text-center flex flex-col items-center justify-center space-y-4 shadow-xs">
            <div className="w-12 h-12 bg-amber-100/80 dark:bg-amber-900/40 text-[#92400E] dark:text-amber-300 rounded-xl flex items-center justify-center border border-[#FDE68A]">
              <AlertTriangle size={26} strokeWidth={2.2} />
            </div>
            <div>
              <h3 className="text-lg font-bold text-[#92400E] dark:text-amber-200 uppercase tracking-tight">
                Fórmula no registrada en el laboratorio
              </h3>
              <p className="text-sm font-medium text-amber-800/90 dark:text-amber-300/80 max-w-lg mx-auto mt-1">
                No existe ficha técnica previa para{' '}
                <strong className="tabular-nums">
                  {sistemaColor} {codigoObjetivo}
                </strong>
                . Inicia una nueva formulación o un ensayo en balanza para registrar la receta.
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-3 mt-2">
              <button
                onClick={() => {
                  setIsEnsayoMode(false);
                  setShowFormulacion(true);
                  setColorEncontrado(null);
                }}
                className="px-5 py-2.5 bg-[#1E293B] hover:bg-[#0F172A] text-white font-semibold uppercase tracking-wider text-xs rounded-lg shadow-xs transition-colors cursor-pointer"
              >
                + Iniciar Formulación Oficial
              </button>
              <button
                onClick={() => {
                  setIsEnsayoMode(true);
                  setShowFormulacion(true);
                  setColorEncontrado(null);
                }}
                className="px-5 py-2.5 bg-white hover:bg-slate-50 text-[#1E293B] border border-slate-300 font-semibold uppercase tracking-wider text-xs rounded-lg shadow-2xs transition-colors cursor-pointer"
              >
                Iniciar como Ensayo / Prueba
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL CATÁLOGO CON FILTROS DE LIMPIEZA Y BOTÓN DE BORRADO PROTEGIDO */}
      {showCatalogModal && (
        <div className="fixed inset-0 bg-slate-900/75 z-[100] flex items-center justify-end p-0 sm:p-2">
          <div className="bg-white dark:bg-[#111827] w-full h-full sm:h-[95vh] sm:w-[580px] sm:rounded-2xl overflow-hidden flex flex-col shadow-xl border border-slate-200 dark:border-slate-800 animate-in slide-in-from-right duration-300">
            <div className="p-5 bg-[#1E293B] text-white border-b border-[#D4AF37]/30 space-y-3 shrink-0">
              <div className="flex justify-between items-center">
                <div className="flex items-center gap-3">
                  <img
                    src="/cdi-logo.png"
                    alt="CDI Exhibiciones"
                    width="400"
                    height="332"
                    className="h-9 w-auto object-contain drop-shadow-sm shrink-0"
                  />
                  <h2 className="text-base sm:text-lg font-bold uppercase tracking-tight flex items-center gap-2 tabular-nums">
                    Catálogo de Colores ({filteredCatalogColors.length})
                  </h2>
                </div>
                <button
                  onClick={() => {
                    setShowCatalogModal(false);
                    setCurrentView('inicio');
                  }}
                  className="px-3.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors text-slate-100 font-semibold flex items-center gap-1.5 cursor-pointer text-xs uppercase"
                >
                  <ArrowLeft size={15} /> Cerrar
                </button>
              </div>

              {/* Buscador interno y filtros para encontrar/limpiar colores de prueba */}
              <div className="space-y-2">
                <input
                  type="text"
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                  placeholder="Filtrar por código, cliente o sistema..."
                  className="w-full px-3.5 py-2 rounded-lg bg-slate-900/80 border border-slate-700 text-xs font-medium text-white placeholder:text-slate-400 outline-none focus:border-[#D4AF37]"
                />
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { id: 'TODOS', label: 'Todos' },
                    { id: 'APROBADOS', label: '✓ Oficiales' },
                    { id: 'ENSAYOS', label: 'Borradores / Pruebas' },
                    { id: 'SOLO_ENSAYOS', label: 'Solo Ensayos' }
                  ].map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setCatalogFilter(f.id)}
                      className={`px-3 py-1 rounded-lg text-[11px] font-semibold uppercase transition-colors cursor-pointer ${
                        catalogFilter === f.id
                          ? 'bg-[#D4AF37] text-slate-950 font-bold'
                          : 'bg-slate-800/80 text-slate-300 border border-slate-700 hover:text-white'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 bg-[#F4F5F7] dark:bg-[#0B1120] custom-scrollbar">
              {isLoadingCatalog ? (
                <div className="flex justify-center items-center h-40">
                  <div className="w-8 h-8 border-3 border-slate-300 border-t-[#1E293B] rounded-full animate-spin"></div>
                </div>
              ) : filteredCatalogColors.length === 0 ? (
                <p className="text-center text-slate-500 font-medium p-8 text-sm">
                  No hay colores que coincidan con este filtro.
                </p>
              ) : (
                <div className="space-y-6">
                  {Object.entries(
                    filteredCatalogColors.slice(0, visibleCatalogLimit).reduce((acc, curr) => {
                      if (!acc[curr.sistema_color]) acc[curr.sistema_color] = [];
                      acc[curr.sistema_color].push(curr);
                      return acc;
                    }, {})
                  ).map(([sistema, colores]) => (
                    <div key={sistema}>
                      <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-3 border-b border-slate-200 dark:border-slate-800 pb-2 tabular-nums">
                        {sistema} ({colores.length})
                      </h3>
                      <div className="grid grid-cols-2 gap-3">
                        {colores.map((c) => {
                          const proc = c.procedimiento_preparacion || {};
                          const isEnsayo = Boolean(proc.es_ensayo);
                          return (
                            <div
                              key={c.id}
                              onClick={() => handleSelectFromCatalog(c)}
                              className="flex flex-col items-start bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-3 rounded-xl hover:border-[#2E435B] transition-all text-left group shadow-xs hover:shadow-md relative overflow-hidden cursor-pointer"
                            >
                              <div
                                className="w-full h-16 rounded-lg mb-2 shadow-inner border border-black/10 relative"
                                style={{ backgroundColor: c.color_hexadecimal || '#ccc' }}
                              >
                                <span
                                  className={`absolute top-1.5 left-1.5 text-[9px] font-bold px-2 py-0.5 rounded-full uppercase shadow-2xs ${
                                    isEnsayo
                                      ? 'bg-slate-100 text-slate-800 border border-slate-300'
                                      : c.estado_aprobacion === 'aprobado_produccion'
                                      ? 'bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0]'
                                      : c.estado_aprobacion === 'pendiente_revision'
                                      ? 'bg-[#FFFBEB] text-[#92400E] border border-[#FDE68A]'
                                      : 'bg-slate-100 text-slate-700 border border-slate-300'
                                  }`}
                                >
                                  {isEnsayo
                                    ? 'Ensayo'
                                    : c.estado_aprobacion === 'aprobado_produccion'
                                    ? 'Aprobado'
                                    : c.estado_aprobacion === 'pendiente_revision'
                                    ? 'En Ajuste'
                                    : 'Borrador'}
                                </span>

                                {/* Botón para Eliminar Color / Limpiar Prueba con Clave de Supervisor */}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    requestProtectedAction('DELETE_COLOR', c);
                                  }}
                                  className="absolute top-1.5 right-1.5 p-1.5 rounded-lg bg-white/90 hover:bg-red-600 text-red-700 hover:text-white border border-red-200 shadow-2xs transition-colors cursor-pointer"
                                  title="Eliminar este color (Requiere clave de Supervisor de Pintura Líquida o Administrador)"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                              <span className="font-bold tabular-nums text-slate-900 dark:text-slate-100 text-sm w-full truncate">
                                {c.codigo_objetivo}
                              </span>
                              {proc.cliente && (
                                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 w-full truncate">
                                  Cliente: {proc.cliente}
                                </span>
                              )}
                              {proc.acabado_produccion && (
                                <span className="text-[11px] font-semibold text-[#2E435B] dark:text-slate-300 w-full truncate">
                                  Acabado: {proc.acabado_produccion}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                  {filteredCatalogColors.length > visibleCatalogLimit && (
                    <button
                      type="button"
                      onClick={() => setVisibleCatalogLimit((prev) => prev + 30)}
                      className="w-full py-2.5 px-4 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-xs font-bold uppercase text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
                    >
                      Cargar más colores ({filteredCatalogColors.length - visibleCatalogLimit} restantes)
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showOperarioModal && (
        <OperarioPasoDos
          colorBorradorId={savedColorId}
          onClose={() => {
            setShowOperarioModal(false);
            setShowFormulacion(false);
            setFilasReceta([]);
            handleBuscar();
          }}
          onGuardarExitoso={() => {
            alert('ETP enviada a revisión con éxito.');
            setShowOperarioModal(false);
            setShowFormulacion(false);
            setFilasReceta([]);
            handleBuscar();
          }}
        />
      )}
    </div>
  );
}

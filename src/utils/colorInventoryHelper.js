import localforage from 'localforage';
import { sanitizePostgrestSearchTerm } from './inputSecurity.js';
import { matchesFlexibleSearch, normalizeSearchText } from './searchFilter.js';

const COLOR_FULL_INV_CACHE_KEY = 'cdi_sc_color_full_inv_v2';
const COLOR_FULL_INV_CACHE_TS_KEY = 'cdi_sc_color_full_inv_ts_v2';
const COLOR_INV_TTL_MS = 30 * 60 * 1000;
const INVENTARIO_LIGHT_SELECT =
  '"Id Referencia", referencia, "Referencia", grupo, subgrupo, linea, existencia, "Saldo", ubicacion';

let memoryFullColorInventory = null;
let memoryFullColorInventoryTs = 0;
let inflightFullInventoryPromise = null;

const toUpperPlain = (val) =>
  String(val ?? '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const cleanErpCode = (val) => {
  if (val === undefined || val === null) return '';
  const raw = String(val).trim();
  if (!raw) return '';
  if (/^\d+\.0+$/.test(raw)) {
    return String(Math.trunc(Number(raw))).trim();
  }
  return raw.replace(/\.0+$/, '').trim();
};

const firstNonEmpty = (...vals) => {
  for (const v of vals) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      return String(v).trim();
    }
  }
  return '';
};

const toSafeNumber = (val) => {
  if (val === undefined || val === null || val === '') return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const parsed = Number(String(val).replace(',', '.').trim());
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * Normaliza una fila cruda o procesada de `inventario` preservando código, descripción y jerarquía de categorías.
 */
export const normalizeInventarioRow = (item) => {
  if (!item || typeof item !== 'object') return null;

  const codigo = cleanErpCode(
    firstNonEmpty(item.id_referencia, item.idreferencia, item['Id Referencia'], item.codigo)
  );
  const descripcion = firstNonEmpty(
    item.referencia,
    item.Referencia,
    item['Referencia'],
    item.descripcion,
    item.Descripcion,
    item['Descripcion'],
    item['Descripción'],
    item.nombre
  );
  const grupo = firstNonEmpty(item.grupo, item.Grupo, item['Grupo']);
  const subgrupo = firstNonEmpty(item.subgrupo, item.Subgrupo, item['Subgrupo']);
  const linea = firstNonEmpty(item.linea, item.Linea, item['Linea'], item['Línea'], item.categoria);
  const ubicacion = firstNonEmpty(item.ubicacion, item.Ubicacion, item['Ubicacion'], item['Ubicación']);
  const existencia = toSafeNumber(item.existencia ?? item.Saldo ?? item['Saldo'] ?? item.cantidad_disponible);

  if (!codigo && !descripcion) return null;

  return {
    id_referencia: codigo,
    idreferencia: codigo,
    codigo,
    descripcion: descripcion || codigo,
    referencia: descripcion || codigo,
    grupo,
    subgrupo,
    linea,
    ubicacion,
    existencia
  };
};

// Patrones de exclusión estructural/tableros/ferretería/eléctricos/empaque
const RE_STRUCTURAL_OR_HARDWARE =
  /\b(BARRA EN U|BARRA|BARRAS|PERFIL|PERFILES|TUBO|TUBOS|ANGULO|ANGULOS|PLATINA|PLATINAS|VARILLA|VARILLAS|COLD ROLLED|HOT ROLLED|COLL ROLLED|GALVANIZADO|INOXIDABLE|CHAPA|CHAPAS|LAMINA|LAMINAS|MALLA|MALLAS|SOLDADURA|ELECTRODO|RIEL|RIELES|OMEGA|MADECOR|MDF|TRIPLEX|TABLEX|AGLOMERADO|MELAMINA|TAPACANTO|CANTO PVC|CANTO RIGIDO|FORMICA|CORIAN|CUARZO|GRANITO|MARMOL|LISTON|ESTIBA|GUACAL|VIDRIO|ESPEJO|POLICARBONATO|POLIESTIRENO|ESTIRENO|PVC ESPUMADO|TROVICEL|ACRILICO CRISTAL|ACRILICO OPAL|LAMINA ACRILICA|BISAGRA|TORNILLO|TUERCA|ARANDELA|PERNO|REMACHE|CHAZO|GRAPA|CLAVO|PUNTILLA|HERRAJE|CERRADURA|MANIJA|TIRADOR|CORREDERA|NIVELADOR|RUEDA|RODAMIENTO|PIE AMIGO|BROCA|FRESA|DISCO DE CORTE|DISCO FLAP|LIJA|CINTA ENMASCARAR|CINTA DOBLE FAZ|CABLE|ALAMBRE|LED|FUENTE|DRIVER|CLAVIJA|TOMACORRIENTE|INTERRUPTOR|BOMBILLO|CAJA CARTON|CARTON CORRUGADO|VINIPEL|STRETCH|ICOPOR|BURBUJA|ZUNCHO|VINILO ADHESIVO)\b/;

const RE_NON_PAINT_BASE =
  /\bBASE\s+(NIVELADORA|METALICA|HIERRO|SOPORTE|PEDESTAL|TV|GIRATORIA|DESLIZANTE|CROMADA|INOX|MADERA|ACRILIC[AO])\b/;

const RE_PHYSICAL_DIMENSIONS =
  /\b\d{2,4}\s*[X*]\s*\d{2,4}(?:\s*[X*]\s*\d{2,4})?\s*(?:MM|CM|MT|M|PULG)?\b/;

const RE_EXPLICIT_CHEMICAL_OR_PAINT =
  /\b(PINTURA|PINTURAS|PINT\.?|PASTA|PASTAS|TINTA|TINTAS|TINTE|TINTES|ENTONADOR|ENTONADORES|ENTONAR|POLIURETANO|POLIURETANOS|POLIUR\.?|ESMALTE|ESMALTES|ESM\.?|LACA|LACAS|BARNIZ|BARNICES|BARN\.?|SELLADOR|SELLADORES|SELL\.?|CATALIZADOR|CATALIZADORES|CAT\.?|ENDURECEDOR|ENDUR\.?|THINNER|THINER|DISOLVENTE|DISOLV\.?|SOLVENTE|AJUSTADOR|AJUST\.?|RETARDADOR|FONDO|PRIMER|IMPRIMANTE|APAREJO|MASILLA|PIGMENTO|PIGMENTOS|COLORANTE|COLORANTES|RECUBRIMIENTO|RECUBRIMIENTOS|PPG|DELTRON|SELEMIX|ENVIROBASE|VALRESA|PINTUCO|SHERWIN|MILESI|ILVA|RENNER|SAPOLIN|EPOXICO|EPOXICA|ELECTROSTATICA|MATEANTE|PERLADO|BICAPA|MONOCAPA|PIROXILINA|NITROCELULOSA|NITRO|ALQUIDICO|ACRILICO LIQUIDO|GELCOAT|PANTONE|RAL|NCS)\b|(?:\bP\.?\s*U\.?\b|\bP\/U\b)/;

const RE_CATEGORY_PAINT_HINT =
  /(PINTUR|POLIUR|QUIMIC|RECUBR|LAC[AO]|BARNIZ|ESMAL|TINT|ENTON|PIGM|COLORIM|SOLVENT|DISOLV|CATALIZ|PPG)/;

const RE_PAINT_CODE_PREFIX =
  /^(POL|ECO|PINT|TINT|COL|BASE|CAT|PPU|PXP|BAR|LAC|ESM|DIS|THI|FON|SEL|PRL|D[789]\d|T\d{2}|P\d{2})[-_ ]?/i;

const RE_PIGMENT_COLOR_WORDS =
  /\b(AMARILLO|AMAR\.?|ROJO|AZUL|VERDE|NARANJA|VIOLETA|MAGENTA|CIAN|TURQUESA|FUCSIA|OCRE|OXIDO|SIENA|UMBRA|BERMELLON|ESCARLATA|LIMON|MARFIL|BEIGE|CREMA|CAOBA|NOGAL|WENGUE|CARAMELO|MIEL|TABACO)\b/;

const RE_NEUTRAL_COLOR_WORDS =
  /\b(BLANCO|NEGRO|GRIS|TRANSPARENTE|TRANSP\.?|DORADO|PLATA|BRONCE|COBRE|ALUMINIO)\b/;

const RE_FINISH_WORDS =
  /\b(BRILLANTE|BRILL\.?|BTE\.?|SATINADO|SATIN\.?|SAT\.?|MATE|SEMIMATE|SEMI-MATE|SEMIBRILLANTE|ALTO BRILLO|TEXTURIZADO|MICROTEXTURIZADO|METALIZADO|PERLADO|POLIURETANO|P\.?\s*U\.?|POLIUR\.?)\b/;

const RE_SERIE_BASE_TOKEN = /\b(840|880|900|915)\b/;

/**
 * Clasifica un ítem del inventario para colorimetría:
 * - paintTier = 2: señal fuerte de pintura / pasta / tinta / poliuretano / categoría química.
 * - paintTier = 1: tono o acabado colorimétrico válido no excluido.
 * - paintTier = 0: resto del inventario (isExcluded = true si corresponde a perfil, lámina, tablero, herraje o dimensión).
 */
export const classifyPaintInventoryItem = (item) => {
  const norm = normalizeInventarioRow(item);
  if (!norm) {
    return { isPaint: false, paintTier: 0, isExcluded: true };
  }

  const codigoUp = toUpperPlain(norm.codigo);
  const descUp = toUpperPlain(norm.descripcion);
  // Evaluar todos los niveles de categoría sin cortocircuito `||`
  const subLineaUp = toUpperPlain([norm.subgrupo, norm.linea].filter(Boolean).join(' '));
  const categoriaCompletaUp = toUpperPlain(
    [norm.grupo, norm.subgrupo, norm.linea].filter(Boolean).join(' ')
  );
  const combinedText = `${codigoUp} ${descUp} ${categoriaCompletaUp}`.trim();

  const hasCategoryHint = RE_CATEGORY_PAINT_HINT.test(subLineaUp);
  const hasExplicitChemical =
    RE_EXPLICIT_CHEMICAL_OR_PAINT.test(codigoUp) ||
    RE_EXPLICIT_CHEMICAL_OR_PAINT.test(descUp) ||
    RE_CATEGORY_PAINT_HINT.test(categoriaCompletaUp);
  const hasBasePaintWord = /\bBASE\b/.test(descUp) && !RE_NON_PAINT_BASE.test(descUp);
  const hasCodePrefix = RE_PAINT_CODE_PREFIX.test(codigoUp);

  const looksStructural =
    RE_STRUCTURAL_OR_HARDWARE.test(combinedText) ||
    RE_PHYSICAL_DIMENSIONS.test(descUp) ||
    /\bACRILICO\s+\d/.test(descUp) ||
    RE_NON_PAINT_BASE.test(descUp);

  // Excluir de forma estricta piezas estructurales, láminas, tableros, ferretería o dimensiones
  // cuando NO exista señal explícita de pintura/química/subgrupo de colorimetría.
  if (looksStructural && !hasExplicitChemical && !hasCategoryHint) {
    return { isPaint: false, paintTier: 0, isExcluded: true };
  }

  if (hasCategoryHint || hasExplicitChemical || hasBasePaintWord || hasCodePrefix) {
    return { isPaint: true, paintTier: 2, isExcluded: false };
  }

  const hasPigmentColor = RE_PIGMENT_COLOR_WORDS.test(descUp);
  const hasNeutralColorWithFinish =
    RE_NEUTRAL_COLOR_WORDS.test(descUp) && RE_FINISH_WORDS.test(descUp);
  const hasSerieBaseToken =
    RE_SERIE_BASE_TOKEN.test(codigoUp) || RE_SERIE_BASE_TOKEN.test(descUp);

  if (hasPigmentColor || hasNeutralColorWithFinish || hasSerieBaseToken) {
    return { isPaint: true, paintTier: 1, isExcluded: false };
  }

  return { isPaint: false, paintTier: 0, isExcluded: false };
};

export const esInsumoPinturaOPasta = (item) => classifyPaintInventoryItem(item).paintTier >= 1;

// Grupos de equivalencia de abreviaturas ERP frecuentes en Ribisoft para colorimetría
const QUERY_SYNONYM_GROUPS = [
  ['brillante', 'brill', 'bte'],
  ['satinado', 'satin', 'sat'],
  ['poliuretano', 'poliur', 'pu', 'p u'],
  ['transparente', 'transp'],
  ['catalizador', 'cataliz', 'cat'],
  ['disolvente', 'disolv', 'thinner', 'thiner', 'ajustador'],
  ['amarillo', 'amar'],
  ['pintura', 'pint']
];

const SYNONYM_LOOKUP = (() => {
  const map = new Map();
  for (const group of QUERY_SYNONYM_GROUPS) {
    for (const term of group) {
      map.set(term, group);
    }
  }
  return map;
})();

const normalizePadded = (val) =>
  normalizeSearchText(val)
    .replace(/[-_/.,;:()[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const tokenMatchesVariant = (combinedPadded, compactFields, variant) => {
  const cleanVariant = normalizePadded(variant);
  if (!cleanVariant) return false;
  if (combinedPadded.includes(cleanVariant)) return true;
  const compactVar = cleanVariant.replace(/[^a-z0-9]/g, '');
  if (!compactVar) return false;
  return compactFields.some((cf) => cf.includes(compactVar));
};

/**
 * Coincidencia flexible con soporte de abreviaturas de pintura/poliuretano (ej. PU, BRILL, CAT).
 */
export const matchesColorInventoryQuery = (rawQuery, itemOrOption) => {
  const cleanQuery = normalizeSearchText(rawQuery);
  if (!cleanQuery) return true;

  const fields = [
    itemOrOption?.codigo,
    itemOrOption?.value,
    itemOrOption?.label,
    itemOrOption?.descripcion,
    itemOrOption?.referencia,
    itemOrOption?.grupo,
    itemOrOption?.subgrupo,
    itemOrOption?.linea
  ].filter(Boolean);

  if (fields.length === 0) return false;
  if (matchesFlexibleSearch(cleanQuery, fields)) return true;

  const tokens = normalizePadded(cleanQuery).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;

  const normFields = fields.map(normalizePadded).filter(Boolean);
  const combinedPadded = normFields.join(' ');
  const compactFields = normFields.map((f) => f.replace(/[^a-z0-9]/g, '')).filter(Boolean);

  return tokens.every((token) => {
    const variants = SYNONYM_LOOKUP.get(token) || [token];
    return variants.some((v) => tokenMatchesVariant(combinedPadded, compactFields, v));
  });
};

/**
 * Construye opciones normalizadas de inventario para el selector de SC Color,
 * excluyendo piezas estructurales, láminas, tableros, herrajes y dimensiones físicas.
 */
export const buildPpgOptionsFromInventory = (inventoryList = []) => {
  if (!Array.isArray(inventoryList) || inventoryList.length === 0) return [];

  const dedup = new Map();

  for (const raw of inventoryList) {
    const norm = normalizeInventarioRow(raw);
    if (!norm) continue;

    const classification = classifyPaintInventoryItem(norm);
    if (classification.isExcluded) continue;

    const codigo = norm.codigo;
    const descripcion = norm.descripcion;
    const key = `${codigo.toUpperCase()}__${descripcion.toUpperCase()}`;

    const label =
      codigo && descripcion && !descripcion.toUpperCase().includes(codigo.toUpperCase())
        ? `${codigo} - ${descripcion}`
        : descripcion || codigo;

    const candidate = {
      value: codigo || descripcion,
      label,
      codigo,
      descripcion,
      grupo: norm.grupo,
      subgrupo: norm.subgrupo,
      linea: norm.linea,
      ubicacion: norm.ubicacion,
      existencia: norm.existencia,
      paintTier: classification.paintTier,
      isExcluded: false
    };

    const prev = dedup.get(key);
    if (!prev || candidate.paintTier > prev.paintTier || (!prev.subgrupo && candidate.subgrupo)) {
      dedup.set(key, candidate);
    }
  }

  return Array.from(dedup.values());
};

const scorePpgOptionMatch = (opt, rawQuery) => {
  const qNorm = normalizePadded(rawQuery);
  const qTokens = qNorm.split(/\s+/).filter(Boolean);
  const codNorm = normalizePadded(opt.codigo || '');
  const descNorm = normalizePadded(opt.descripcion || '');
  const fullNorm = `${codNorm} ${descNorm}`.trim();

  let score = 0;

  if (opt.paintTier === 2) score += 1000;
  else if (opt.paintTier === 1) score += 550;

  if (codNorm && qNorm && codNorm === qNorm) {
    score += 500;
  }

  for (const token of qTokens) {
    const variants = SYNONYM_LOOKUP.get(token) || [token];
    let matchedExactSegment = false;
    let matchedSubstring = false;

    for (const v of variants) {
      const cleanV = normalizePadded(v);
      if (!cleanV) continue;
      const reWord = new RegExp(`(?:^|\\s)${escapeRegExp(cleanV)}(?:$|\\s)`);
      if (reWord.test(fullNorm)) {
        matchedExactSegment = true;
        break;
      }
      if (fullNorm.includes(cleanV)) {
        matchedSubstring = true;
      }
    }

    if (matchedExactSegment) score += 350;
    else if (matchedSubstring) score += 15;
  }

  if (qNorm && descNorm.includes(qNorm)) {
    score += 180;
  }

  if (qTokens[0] && (codNorm.startsWith(qTokens[0]) || descNorm.startsWith(qTokens[0]))) {
    score += 80;
  }

  if (Number(opt.existencia) > 0) {
    score += 20;
  }

  return score;
};

/**
 * Filtra y ordena opciones PPG por relevancia real de colorimetría:
 * - Sin consulta: muestra los ítems de pintura/pasta/acabado (`paintTier >= 1`) ordenados por nivel y nombre.
 * - Con consulta: prioriza coincidencias de pintura (`paintTier >= 1`) sobre coincidencias no excluidas (`paintTier === 0`).
 */
export const filterAndRankPpgOptions = (options = [], rawQuery = '', maxResults = 300) => {
  if (!Array.isArray(options) || options.length === 0) return [];

  const query = normalizeSearchText(rawQuery);
  if (!query) {
    return options
      .filter((opt) => opt.paintTier >= 1)
      .sort((a, b) => {
        if (b.paintTier !== a.paintTier) return b.paintTier - a.paintTier;
        return String(a.label || '').localeCompare(String(b.label || ''), 'es');
      })
      .slice(0, maxResults);
  }

  const matched = options.filter(
    (opt) => !opt.isExcluded && matchesColorInventoryQuery(query, opt)
  );
  if (matched.length === 0) return [];

  const paintMatches = matched.filter((opt) => opt.paintTier >= 1);
  const nonPaintMatches = matched.filter((opt) => opt.paintTier === 0);

  let selected;
  if (paintMatches.length >= 5) {
    selected = paintMatches;
  } else if (paintMatches.length > 0) {
    selected = [...paintMatches, ...nonPaintMatches];
  } else {
    selected = nonPaintMatches;
  }

  return selected
    .map((opt) => ({ opt, score: scorePpgOptionMatch(opt, query) }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return String(a.opt.label || '').localeCompare(String(b.opt.label || ''), 'es');
    })
    .slice(0, maxResults)
    .map((entry) => entry.opt);
};

/**
 * Fusiona múltiples listas de inventario deduplicando por código o descripción
 * y preservando el registro con información más completa (`subgrupo`/`linea`/`referencia`).
 */
export const mergeInventoryLists = (...lists) => {
  const map = new Map();

  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const norm = normalizeInventarioRow(raw);
      if (!norm) continue;
      if (classifyPaintInventoryItem(norm).isExcluded) continue;

      const key = norm.codigo
        ? `C:${norm.codigo.toUpperCase()}`
        : `D:${norm.descripcion.toUpperCase()}`;
      const prev = map.get(key);
      if (!prev) {
        map.set(key, norm);
        continue;
      }
      map.set(key, {
        ...prev,
        ...norm,
        codigo: norm.codigo || prev.codigo,
        id_referencia: norm.id_referencia || prev.id_referencia,
        idreferencia: norm.idreferencia || prev.idreferencia,
        descripcion:
          norm.descripcion && norm.descripcion !== norm.codigo
            ? norm.descripcion
            : prev.descripcion,
        referencia:
          norm.referencia && norm.referencia !== norm.codigo
            ? norm.referencia
            : prev.referencia,
        grupo: norm.grupo || prev.grupo,
        subgrupo: norm.subgrupo || prev.subgrupo,
        linea: norm.linea || prev.linea,
        ubicacion: norm.ubicacion || prev.ubicacion,
        existencia: norm.existencia || prev.existencia
      });
    }
  }

  return Array.from(map.values());
};

/**
 * Carga paginada completa del catálogo `inventario` desde Supabase (superando cortes de 1,000 / 6,000 filas),
 * respetando estrictamente el candado de sesión y cacheando registros no excluidos en `localforage`.
 */
export const loadCompleteColorInventory = async (supabase, seedList = []) => {
  const now = Date.now();

  if (
    Array.isArray(memoryFullColorInventory) &&
    memoryFullColorInventory.length > 0 &&
    now - memoryFullColorInventoryTs < COLOR_INV_TTL_MS
  ) {
    return mergeInventoryLists(memoryFullColorInventory, seedList);
  }

  if (inflightFullInventoryPromise) {
    const cached = await inflightFullInventoryPromise;
    return mergeInventoryLists(cached, seedList);
  }

  inflightFullInventoryPromise = (async () => {
    try {
      const [cachedRows, cachedTs] = await Promise.all([
        localforage.getItem(COLOR_FULL_INV_CACHE_KEY).catch(() => null),
        localforage.getItem(COLOR_FULL_INV_CACHE_TS_KEY).catch(() => 0)
      ]);

      if (
        Array.isArray(cachedRows) &&
        cachedRows.length > 0 &&
        Number.isFinite(Number(cachedTs)) &&
        now - Number(cachedTs) < COLOR_INV_TTL_MS
      ) {
        memoryFullColorInventory = cachedRows;
        memoryFullColorInventoryTs = Number(cachedTs);
        return cachedRows;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return Array.isArray(cachedRows) ? cachedRows : [];
      }

      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData?.session?.user) {
        return Array.isArray(cachedRows) ? cachedRows : [];
      }

      const step = 1000;
      const maxRows = 35000;
      let from = 0;
      let allRows = [];
      let selectExpr = INVENTARIO_LIGHT_SELECT;
      let hasMore = true;

      while (hasMore && allRows.length < maxRows) {
        let { data, error } = await supabase
          .from('inventario')
          .select(selectExpr)
          .range(from, from + step - 1);

        if (error && from === 0 && selectExpr !== '*') {
          selectExpr = '*';
          const fallback = await supabase
            .from('inventario')
            .select('*')
            .range(from, from + step - 1);
          data = fallback.data;
          error = fallback.error;
        }

        if (error || !Array.isArray(data) || data.length === 0) {
          hasMore = false;
        } else {
          allRows = allRows.concat(data);
          from += step;
          if (data.length < step) hasMore = false;
        }
      }

      if (allRows.length > 0) {
        const cleanMerged = mergeInventoryLists(allRows, seedList);
        memoryFullColorInventory = cleanMerged;
        memoryFullColorInventoryTs = Date.now();
        localforage.setItem(COLOR_FULL_INV_CACHE_KEY, cleanMerged).catch(() => {});
        localforage
          .setItem(COLOR_FULL_INV_CACHE_TS_KEY, memoryFullColorInventoryTs)
          .catch(() => {});
        return cleanMerged;
      }

      return Array.isArray(cachedRows) ? cachedRows : [];
    } catch (err) {
      console.warn('Aviso cargando inventario completo para SC Color:', err?.message || err);
      return [];
    } finally {
      inflightFullInventoryPromise = null;
    }
  })();

  const resolved = await inflightFullInventoryPromise;
  return mergeInventoryLists(resolved, seedList);
};

/**
 * Consulta dirigida en vivo en Supabase `inventario` para términos escritos por el usuario (2+ caracteres),
 * útil para localizar de inmediato referencias puntuales como `840`, `880`, `900` o `AMARILLO BRILLANTE`.
 */
export const queryColorInventoryLive = async (supabase, rawQuery) => {
  const cleanQuery = normalizeSearchText(rawQuery);
  if (!cleanQuery || cleanQuery.length < 2) return [];
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return [];

  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session?.user) return [];

    const tokens = cleanQuery.split(/\s+/).filter(Boolean);
    const primaryToken = tokens.reduce(
      (longest, t) => (t.length > longest.length ? t : longest),
      tokens[0] || ''
    );
    const safeToken = sanitizePostgrestSearchTerm(primaryToken, { maxLength: 60 });
    if (!safeToken) return [];

    const queries = [
      supabase.from('inventario').select('*').ilike('referencia', `%${safeToken}%`).limit(80)
    ];

    if (/\d/.test(safeToken)) {
      queries.push(
        supabase.from('inventario').select('*').ilike('"Id Referencia"', `%${safeToken}%`).limit(80)
      );
    }

    const responses = await Promise.all(queries);
    const rawRows = responses.flatMap((res) =>
      !res.error && Array.isArray(res.data) ? res.data : []
    );

    return mergeInventoryLists(rawRows);
  } catch (_) {
    return [];
  }
};

/**
 * Utilidad central de búsqueda y filtrado flexible para CDI Exhibiciones.
 * Soporta palabras sueltas en cualquier orden, fragmentos parciales,
 * ignorando tildes, mayúsculas y guiones/puntuación (ej. `ECO-840` <-> `840`).
 */

export const normalizeSearchText = (value) => {
  if (value === null || value === undefined) return '';
  return String(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
};

export const normalizeCompactCode = (value) =>
  normalizeSearchText(value).replace(/[^a-z0-9]/g, '');

const flattenFieldValues = (fields, out = []) => {
  if (fields === null || fields === undefined) return out;
  if (Array.isArray(fields)) {
    for (let i = 0; i < fields.length; i += 1) {
      flattenFieldValues(fields[i], out);
    }
    return out;
  }
  if (typeof fields === 'object') {
    const vals = Object.values(fields);
    for (let i = 0; i < vals.length; i += 1) {
      flattenFieldValues(vals[i], out);
    }
    return out;
  }
  const str = String(fields).trim();
  if (str) out.push(str);
  return out;
};

export const matchesFlexibleSearch = (query, fields = []) => {
  const normQuery = normalizeSearchText(query);
  if (!normQuery) return true;

  const tokens = normQuery.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;

  const rawValues = flattenFieldValues(fields);
  if (rawValues.length === 0) return false;

  const normFields = rawValues.map(normalizeSearchText).filter(Boolean);
  if (normFields.length === 0) return false;

  const combinedText = normFields.join(' ');
  const compactFields = normFields
    .map((f) => f.replace(/[^a-z0-9]/g, ''))
    .filter(Boolean);

  return tokens.every((token) => {
    if (combinedText.includes(token)) return true;
    const compactToken = token.replace(/[^a-z0-9]/g, '');
    if (!compactToken) return false;
    return compactFields.some((cf) => cf.includes(compactToken));
  });
};

export const buildFlexibleSelectFilter = (getFieldsFn) => (candidate, rawInput) => {
  if (!rawInput || !String(rawInput).trim()) return true;
  const fields =
    typeof getFieldsFn === 'function'
      ? getFieldsFn(candidate)
      : [
          candidate?.value,
          candidate?.label,
          candidate?.data?.codigo,
          candidate?.data?.descripcion,
          candidate?.data?.grupo,
          candidate?.data?.subgrupo
        ];
  return matchesFlexibleSearch(rawInput, fields);
};

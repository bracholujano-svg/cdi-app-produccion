import { useState, useEffect } from 'react';

/**
 * Hook nativo para estabilizar valores de entrada (búsqueda / filtros)
 * tras un retardo en milisegundos, evitando re-renderizados costosos por cada tecla.
 * Si el valor se limpia a cadena vacía (''), actualiza de inmediato para respuesta ágil.
 */
export function useDebouncedValue(value, delay = 250) {
  const [debouncedValue, setDebouncedValue] = useState(value);

  useEffect(() => {
    if (value === '' || delay <= 0) {
      setDebouncedValue(value);
      return;
    }

    const timer = setTimeout(() => {
      setDebouncedValue(value);
    }, delay);

    return () => clearTimeout(timer);
  }, [value, delay]);

  return debouncedValue;
}

export default useDebouncedValue;

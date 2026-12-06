// src/workers/dataProcessor.worker.js
// Este Web Worker permite ejecutar filtros y algoritmos sobre miles de registros en un hilo paralelo.
// Evita que la interfaz de React se congele (evita el bloqueo del Single Thread del navegador).

self.addEventListener('message', (e) => {
    const { action, payload } = e.data;
  
    if (action === 'FILTER_MASSIVE_DATA') {
      try {
        const { data, searchTerm } = payload;
        
        if (!searchTerm) {
          self.postMessage({ status: 'SUCCESS', data: data });
          return;
        }

        const normalize = (v) =>
          String(v ?? '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, ' ')
            .trim();

        const normalizedQuery = normalize(searchTerm);
        const searchTerms = normalizedQuery ? normalizedQuery.split(' ').filter(Boolean) : [];
        if (searchTerms.length === 0) {
          self.postMessage({ status: 'SUCCESS', data: data });
          return;
        }

        // Filtrado intensivo sobre arrays grandes (ej. Inventario o Catálogos)
        const results = data.filter(item => {
          const haystack = [
            item.descripcion,
            item.referencia,
            item.id_referencia,
            item.idreferencia,
            item.codigo_barras,
            item.grupo,
            item.subgrupo
          ]
            .map(normalize)
            .filter(Boolean)
            .join(' ');
          return searchTerms.every(term => haystack.includes(term));
        });
  
        // Enviar resultados procesados de vuelta al hilo principal de React
        self.postMessage({ status: 'SUCCESS', data: results });
      } catch (error) {
        self.postMessage({ status: 'ERROR', error: error.message });
      }
    }
  });

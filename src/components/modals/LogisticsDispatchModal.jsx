import React, { useState, useEffect, useMemo } from 'react';
import {
  Truck,
  X,
  Calendar,
  User,
  FileText,
  AlertCircle,
  Package,
  Printer,
  CheckCircle2
} from 'lucide-react';
import { useAppContext } from '../../context/AppContext';
import CDILogo from '../ui/CDILogo';
import {
  LABEL_PAGE_PRESETS,
  printDispatchLabelsOrSheet,
  getNextPackingAndRemisionConsecutives
} from '../../utils/colorQrHelper';
import { buildDispatchPackagesDataset } from '../../utils/dispatchAuditHelper';

export default function LogisticsDispatchModal({
  isOpen,
  orders = [],
  packagesToDispatch = [],
  onClose,
  onConfirm
}) {
  const { supervisorProfile, packingLists, orders: allPlantOrders } = useAppContext();

  const [fechaDespacho, setFechaDespacho] = useState(() => new Date().toISOString().split('T')[0]);
  const [tipoTransporte, setTipoTransporte] = useState('Propio');
  const [empresaTransporte, setEmpresaTransporte] = useState('');
  const [nombreChofer, setNombreChofer] = useState('');
  const [cedulaChofer, setCedulaChofer] = useState('');
  const [placaMarca, setPlacaMarca] = useState('');
  const [precintoSeguridad, setPrecintoSeguridad] = useState('');
  const [guiaRemesa, setGuiaRemesa] = useState('');
  const [numeroEmpaque, setNumeroEmpaque] = useState('');
  const [autorizadoPor, setAutorizadoPor] = useState(supervisorProfile?.name || '');
  const [nota, setNota] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Configuración de Impresión de Despachos (Térmica 100×80 vs Hoja Carta / A4 Láser)
  const [dispatchPaperPreset, setDispatchPaperPreset] = useState('100x80');
  const [dispatchOrientation, setDispatchOrientation] = useState('landscape');
  const [dispatchScalePct, setDispatchScalePct] = useState(100);
  const [autoPrintOnConfirm, setAutoPrintOnConfirm] = useState(true);

  useEffect(() => {
    if (isOpen && orders && orders.length > 0) {
      setFechaDespacho(new Date().toISOString().split('T')[0]);
      setAutorizadoPor(supervisorProfile?.name || '');
      setErrorMsg('');

      const firstOrd = orders[0] || {};
      const targetPed = firstOrd.pedidoNum || firstOrd.order_no || firstOrd.orden || '';
      const consec = getNextPackingAndRemisionConsecutives(
        packingLists,
        allPlantOrders || orders,
        targetPed
      );

      setGuiaRemesa(
        firstOrd.resumenEmpaque?.codigoRemision ||
          firstOrd.guia_despacho ||
          consec.codigoRemision ||
          'REM-0001'
      );
      setNumeroEmpaque(
        firstOrd.resumenEmpaque?.numeroEmpaque ||
          firstOrd.datos_logistica?.numeroEmpaque ||
          consec.numeroEmpaque ||
          'EMP-0001'
      );
    }
  }, [isOpen, supervisorProfile, orders, packingLists, allPlantOrders]);

  const packageAuditSummary = useMemo(() => {
    if (!isOpen || !orders || orders.length === 0) {
      return { total: 0, received: 0, pending: 0, packageKeys: [] };
    }
    if (Array.isArray(packagesToDispatch) && packagesToDispatch.length > 0) {
      const received = packagesToDispatch.filter(
        (p) => p.estadoEfectivo === 'RECIBIDO_DESPACHOS' || Boolean(p.recibidoAt)
      ).length;
      return {
        total: packagesToDispatch.length,
        received,
        pending: Math.max(0, packagesToDispatch.length - received),
        packageKeys: packagesToDispatch.map((p) => p.bultoKey).filter(Boolean)
      };
    }

    const pedSet = new Set(
      orders.map((o) => String(o?.pedidoNum || '').trim().toUpperCase()).filter(Boolean)
    );
    const dataset = buildDispatchPackagesDataset(packingLists, allPlantOrders || orders);
    const matching = dataset.allDeliveredPackages.filter((p) => pedSet.has(p.pedidoNum));
    const received = matching.filter(
      (p) => p.estadoEfectivo === 'RECIBIDO_DESPACHOS' || Boolean(p.recibidoAt)
    ).length;
    const pending = matching.filter((p) => p.estadoEfectivo === 'PENDIENTE_RECEPCION').length;
    return {
      total: matching.length,
      received,
      pending,
      packageKeys: matching.map((p) => p.bultoKey)
    };
  }, [isOpen, orders, packagesToDispatch, packingLists, allPlantOrders]);

  if (!isOpen || !orders || orders.length === 0) return null;

  const handlePrintDispatch = (dispatchMode = 'ETIQUETAS_DESPACHO', overridePreset = null) => {
    const presetToUse = overridePreset || dispatchPaperPreset;
    const first = orders[0] || {};
    printDispatchLabelsOrSheet(
      {
        order_no: first.pedidoNum || first.order_no || 'S/O',
        client_name: first.cliente || first.client_name || 'CLIENTE CDI',
        project_name: first.nombre_proyecto || first.project_name || 'DESPACHO PLANTA',
        remision: guiaRemesa.trim() || 'REM-0001',
        numero_empaque: numeroEmpaque.trim() || 'EMP-0001',
        carrier: empresaTransporte.trim() || tipoTransporte || 'Transporte CDI',
        plate: placaMarca.trim() || 'S/P',
        driver_name: nombreChofer.trim().toUpperCase() || 'CONDUCTOR AUTORIZADO',
        destination: first.cliente || 'CLIENTE CDI',
        receiver_name: first.cliente || 'CLIENTE CDI',
        observations: nota.trim(),
        dispatched_at: fechaDespacho,
        items: orders.map((o) => ({
          order_no: o.pedidoNum || o.order_no,
          item_code: o.codArticulo || o.item_code || 'S/C',
          part_description: o.nombre || o.part_description || 'PIEZA DESPACHADA',
          quantity: Number(o.cantidad || o.quantity || 1),
          area: 'DESPACHOS'
        }))
      },
      {
        dispatchMode,
        presetId: presetToUse,
        orientation:
          presetToUse === 'letter' || presetToUse === 'a4'
            ? dispatchMode === 'REMISION_DESPACHO'
              ? 'portrait'
              : dispatchOrientation
            : dispatchOrientation,
        scalePct: dispatchScalePct
      }
    );
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!nombreChofer.trim()) {
      setErrorMsg('El nombre del chofer o responsable del transporte es obligatorio.');
      return;
    }

    const nowIso = new Date().toISOString();
    const resolvedSupervisor =
      autorizadoPor.trim().toUpperCase() ||
      supervisorProfile?.name ||
      'SUPERVISOR DESPACHOS';

    const logisticaData = {
      tipoTransporte,
      empresaTransporte: empresaTransporte.trim(),
      nombreChofer: nombreChofer.trim().toUpperCase(),
      cedulaChofer: cedulaChofer.trim(),
      placaMarca: placaMarca.trim().toUpperCase(),
      precintoSeguridad: precintoSeguridad.trim(),
      guiaRemesa: guiaRemesa.trim() || 'REM-0001',
      numeroEmpaque: numeroEmpaque.trim() || 'EMP-0001',
      despachadoPor: resolvedSupervisor,
      fechaSalidaIso: nowIso
    };

    if (autoPrintOnConfirm) {
      handlePrintDispatch('REMISION_DESPACHO', 'letter');
    }

    if (onConfirm) {
      onConfirm({
        ids: orders.map((o) => o.id),
        date: fechaDespacho,
        dispatchedAtIso: nowIso,
        packageKeys: packageAuditSummary.packageKeys,
        logisticaData,
        supervisor: resolvedSupervisor,
        nota: nota.trim()
      });
    }
  };

  const totalUnidades = orders.reduce((sum, o) => sum + (parseInt(o.cantidad) || 1), 0);
  const inputClass =
    'w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#2E435B] focus:ring-2 focus:ring-[#D4AF37]/20';
  const labelClass = 'block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1';

  return (
    <div className="fixed inset-0 bg-slate-900/75 z-[150] flex items-center justify-center p-2 sm:p-4 animate-in fade-in duration-150">
      <div className="bg-white dark:bg-[#111827] w-full max-w-2xl max-h-[92vh] rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden animate-in zoom-in-95 duration-200">
        {/* Cabecera minimalista */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-white dark:bg-[#111827] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <CDILogo heightClass="h-8 w-auto" className="shrink-0" />
            <div className="h-5 w-px bg-slate-200 dark:bg-slate-700 hidden sm:block shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100">
                  Registrar salida logística
                </h3>
                <span className="px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-slate-800 border border-[#E2E8F0] dark:border-slate-700 text-[#334155] dark:text-slate-200 text-[11px] font-mono font-medium tabular-nums">
                  {guiaRemesa || 'REM-0001'}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-slate-800 border border-[#E2E8F0] dark:border-slate-700 text-[#334155] dark:text-slate-200 text-[11px] font-mono font-medium tabular-nums">
                  {numeroEmpaque || 'EMP-0001'}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate tabular-nums">
                {orders.length === 1
                  ? `Pedido #${orders[0]?.pedidoNum} · ${orders[0]?.nombre || ''} (${orders[0]?.cantidad || 1} unds)`
                  : `${orders.length} ítems seleccionados (${totalUnidades} unidades en total)`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500 hover:text-slate-800 dark:hover:text-white transition-colors cursor-pointer shrink-0"
            title="Cancelar"
          >
            <X size={16} />
          </button>
        </div>

        {/* Franja de estado de recepción de bultos */}
        <div className="px-4 py-2 bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <span className="text-slate-600 dark:text-slate-300 flex items-center gap-1.5 tabular-nums">
            <Package size={14} className="text-slate-500" />
            <span>
              Consecutivo:{' '}
              <strong className="font-semibold text-slate-900 dark:text-slate-100">
                {guiaRemesa || 'REM-0001'} · {numeroEmpaque || 'EMP-0001'}
              </strong>
            </span>
          </span>

          {packageAuditSummary.total > 0 ? (
            <div className="flex items-center gap-2 flex-wrap tabular-nums">
              <span
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                  packageAuditSummary.pending === 0
                    ? 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0] dark:bg-emerald-950/45 dark:text-emerald-300 dark:border-emerald-800/60'
                    : 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A] dark:bg-amber-950/45 dark:text-amber-300 dark:border-amber-800/60'
                }`}
              >
                <CheckCircle2 size={12} />
                {packageAuditSummary.received}/{packageAuditSummary.total} bultos recibidos en muelle
              </span>
            </div>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#FFFBEB] text-[#92400E] border border-[#FDE68A] dark:bg-amber-950/45 dark:text-amber-300 dark:border-amber-800/60">
              En espera → Despachado
            </span>
          )}
        </div>

        {/* Formulario Logístico */}
        <form onSubmit={handleSubmit} className="p-4 overflow-y-auto custom-scrollbar space-y-3.5 flex-1">
          {errorMsg && (
            <div className="p-2.5 rounded-lg bg-[#FEF2F2] dark:bg-rose-950/40 border border-[#FECACA] dark:border-rose-800/60 text-[#991B1B] dark:text-rose-300 text-xs font-medium flex items-center gap-2">
              <AlertCircle size={15} className="shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {packageAuditSummary.pending > 0 && (
            <div className="p-2.5 rounded-lg bg-[#FFFBEB] dark:bg-amber-950/30 border border-[#FDE68A] dark:border-amber-800/60 text-[#92400E] dark:text-amber-300 text-xs flex items-center gap-2">
              <AlertCircle size={14} className="shrink-0" />
              <span className="tabular-nums">
                Aún figuran {packageAuditSummary.pending} bulto(s) sin chuleo previo en Mesa de Recepción; al confirmar salida quedarán auditados automáticamente con fecha actual.
              </span>
            </div>
          )}

          {/* Consecutivos */}
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Código de remisión *</label>
              <input
                type="text"
                value={guiaRemesa}
                onChange={(e) => setGuiaRemesa(e.target.value.toUpperCase())}
                placeholder="REM-0001"
                className={`${inputClass} font-mono uppercase`}
                required
              />
            </div>
            <div>
              <label className={labelClass}>Número de empaque *</label>
              <input
                type="text"
                value={numeroEmpaque}
                onChange={(e) => setNumeroEmpaque(e.target.value.toUpperCase())}
                placeholder="EMP-0001"
                className={`${inputClass} font-mono uppercase`}
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Fecha oficial de salida *</label>
              <div className="flex items-center gap-2 h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700">
                <Calendar size={14} className="text-slate-400 shrink-0" />
                <input
                  type="date"
                  value={fechaDespacho}
                  onChange={(e) => setFechaDespacho(e.target.value)}
                  className="bg-transparent outline-none w-full text-xs font-medium text-slate-800 dark:text-slate-100 tabular-nums"
                  required
                />
              </div>
            </div>

            <div>
              <label className={labelClass}>Tipo de transporte *</label>
              <select
                value={tipoTransporte}
                onChange={(e) => setTipoTransporte(e.target.value)}
                className={`${inputClass} cursor-pointer`}
              >
                <option value="Propio">Vehículo propio (CDI)</option>
                <option value="Contratado por CDI">Transporte contratado por CDI</option>
                <option value="Cliente">Retira el cliente</option>
              </select>
            </div>

            <div>
              <label className={labelClass}>Empresa transportadora</label>
              <input
                type="text"
                value={empresaTransporte}
                onChange={(e) => setEmpresaTransporte(e.target.value)}
                placeholder="Ej. Servientrega, Envia, Propia..."
                className={inputClass}
              />
            </div>

            <div>
              <label className={labelClass}>Nombre del chofer / transportista *</label>
              <input
                type="text"
                value={nombreChofer}
                onChange={(e) => {
                  setNombreChofer(e.target.value);
                  setErrorMsg('');
                }}
                placeholder="Nombre y apellido completo"
                className={inputClass}
                required
              />
            </div>

            <div>
              <label className={labelClass}>Cédula / documento</label>
              <input
                type="text"
                value={cedulaChofer}
                onChange={(e) => setCedulaChofer(e.target.value)}
                placeholder="N° cédula o pasaporte"
                className={`${inputClass} tabular-nums`}
              />
            </div>

            <div>
              <label className={labelClass}>Placa y marca del vehículo</label>
              <input
                type="text"
                value={placaMarca}
                onChange={(e) => setPlacaMarca(e.target.value)}
                placeholder="Ej. WOB-456 Chevrolet NPR"
                className={`${inputClass} uppercase`}
              />
            </div>

            <div>
              <label className={labelClass}>N° contenedor / precinto</label>
              <input
                type="text"
                value={precintoSeguridad}
                onChange={(e) => setPrecintoSeguridad(e.target.value)}
                placeholder="Ej. PREC-98471"
                className={inputClass}
              />
            </div>

            <div>
              <label className={labelClass}>Supervisor que autoriza salida</label>
              <div className="flex items-center gap-2 h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700">
                <User size={14} className="text-slate-400 shrink-0" />
                <input
                  type="text"
                  value={autorizadoPor}
                  onChange={(e) => setAutorizadoPor(e.target.value)}
                  placeholder="Nombre del responsable"
                  className="bg-transparent outline-none w-full text-xs font-medium text-slate-800 dark:text-slate-100"
                />
              </div>
            </div>
          </div>

          <div>
            <label className={labelClass}>Observaciones de entrega en muelle</label>
            <textarea
              value={nota}
              onChange={(e) => setNota(e.target.value)}
              placeholder="Condiciones de carga, novedades o instrucciones al transportista..."
              className="w-full p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 h-16 outline-none focus:border-[#2E435B]"
            />
          </div>

          {/* Impresión compacta */}
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                <Printer size={14} className="text-slate-500" />
                Impresión oficial CDI
              </span>
              <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoPrintOnConfirm}
                  onChange={(e) => setAutoPrintOnConfirm(e.target.checked)}
                  className="w-3.5 h-3.5 rounded accent-[#1E293B] cursor-pointer"
                />
                Imprimir remisión al confirmar salida
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
              <div className="sm:col-span-6">
                <label className={labelClass}>Papel / etiqueta</label>
                <select
                  value={dispatchPaperPreset}
                  onChange={(e) => {
                    const val = e.target.value;
                    setDispatchPaperPreset(val);
                    const found = LABEL_PAGE_PRESETS.find((p) => p.id === val);
                    if (found?.defaultOrientation) setDispatchOrientation(found.defaultOrientation);
                  }}
                  className="w-full h-8 px-2.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100 cursor-pointer"
                >
                  <optgroup label="Impresora térmica">
                    {LABEL_PAGE_PRESETS.filter((p) => p.category === 'termica').map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Hoja estándar (Láser)">
                    {LABEL_PAGE_PRESETS.filter((p) => p.category === 'hoja').map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </div>

              <div className="sm:col-span-3">
                <label className={labelClass}>Orientación</label>
                <select
                  value={dispatchOrientation}
                  onChange={(e) => setDispatchOrientation(e.target.value)}
                  className="w-full h-8 px-2.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100 cursor-pointer"
                >
                  <option value="landscape">Horizontal</option>
                  <option value="portrait">Vertical</option>
                </select>
              </div>

              <div className="sm:col-span-3">
                <label className={`${labelClass} tabular-nums`}>Escala ({dispatchScalePct}%)</label>
                <input
                  type="number"
                  min={65}
                  max={150}
                  step={5}
                  value={dispatchScalePct}
                  onChange={(e) => setDispatchScalePct(Number(e.target.value) || 100)}
                  className="w-full h-8 px-2.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs text-center text-slate-800 dark:text-slate-100 tabular-nums"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handlePrintDispatch('ETIQUETAS_DESPACHO')}
                className="flex-1 h-8 px-3 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Printer size={13} /> Etiqueta despacho ({dispatchPaperPreset})
              </button>
              <button
                type="button"
                onClick={() =>
                  handlePrintDispatch(
                    'REMISION_DESPACHO',
                    dispatchPaperPreset === '100x80' ? 'letter' : dispatchPaperPreset
                  )
                }
                className="flex-1 h-8 px-3 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <FileText size={13} /> Remisión (Carta / A4)
              </button>
            </div>
          </div>

          {/* Botones finales */}
          <div className="pt-1 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-700 dark:text-slate-200 font-medium text-xs cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="h-9 px-4 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] text-white font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Truck size={14} /> Confirmar salida y marcar despachado
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

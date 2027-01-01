/**
 * Objetivos y rendimiento del equipo comercial (migs 159-164).
 *
 * El panel muestra a TODOS los preventistas de la sucursal —vendieran o no—
 * con sus objetivos, a quién están asignados y el progreso, sin tener que
 * expandir nada. Un preventista que no vendió en el mes es justamente el que
 * hay que ver: esconderlo (que era lo que pasaba al armar la lista desde los
 * pedidos entregados) dejaba objetivos invisibles.
 *
 * El avance viene embebido en el mismo RPC, y sale del mismo cálculo que ve el
 * preventista en su dashboard, así que los números no pueden discrepar.
 *
 * Expandir la fila agrega el desglose por marca y por categoría.
 */
import { memo, useState } from 'react';
import { Loader2, ChevronRight, Target, Users, UserPlus, TrendingUp, Pencil, Trash2, Copy } from 'lucide-react';
import { formatPrecio } from '../../utils/formatters';
import { textoVentaEmpleadosMetas } from '../../utils/ventaEmpleados';
import { hoyArgentinaLocal } from '../../utils/fechaLocal';
import { moverMes, nombreMes } from '../../utils/copiaMetas';
import BarraProgresoMeta from '../metas/BarraProgresoMeta';
import { Button } from '../ui/Button';
import type { AvanceMeta, RendimientoPreventista, RendimientoResultado } from '../../hooks/queries';
import { SinVidrio } from '../ui/vidrio';
import { METAS_POR_ENTREGA_DESDE } from '../../utils/diaDeVenta';

export interface VistaMetasPreventistasProps {
  resultado?: RendimientoResultado;
  loading: boolean;
  periodo: string;
  onCambiarPeriodo: (periodo: string) => void;
  onAbrirObjetivos: () => void;
  onEditarMeta: (meta: AvanceMeta, preventistaId: string) => void;
  onEliminarMeta: (meta: AvanceMeta) => void;
  eliminando?: boolean;
  /**
   * «Copiar las de <mes anterior>», sólo mirando el mes en curso o el siguiente. `sinMetas`: el mes
   * anterior no tiene ninguna (el botón queda apagado y lo dice).
   */
  copiarMesAnterior?: { mes: string; disponible: boolean; sinMetas: boolean; onCopiar: () => void };
}

const FilaPreventista = memo(function FilaPreventista({
  p,
  onEditarMeta,
  onEliminarMeta,
  eliminando,
  empleadosCuentaMetas,
}: {
  p: RendimientoPreventista;
  /** #1727: si la venta a empleados cuenta para las metas (el texto de su línea); null: distinto por sucursal. */
  empleadosCuentaMetas?: boolean | null;
  onEditarMeta: VistaMetasPreventistasProps['onEditarMeta'];
  onEliminarMeta: VistaMetasPreventistasProps['onEliminarMeta'];
  eliminando?: boolean;
}) {
  const [abierta, setAbierta] = useState(false);
  const metas = p.metas ?? [];
  const resumen = p.resumen_metas ?? { total: 0, cumplidas: 0, en_riesgo: 0 };
  const preventistaId = p.preventista_id;
  const ventaSinCosto = p.venta_sin_costo ?? 0;

  return (
    <>
      <tr
        className="border-b dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700/40 cursor-pointer"
        onClick={() => setAbierta(v => !v)}
      >
        <td className="px-3 py-2.5">
          <span className="flex items-center gap-1.5 font-medium dark:text-white">
            <ChevronRight className={`w-4 h-4 text-gray-400 transition-transform ${abierta ? 'rotate-90' : ''}`} />
            {p.nombre}
            {p.rol && p.rol !== 'preventista' && (
              <span className="text-xs px-1.5 py-0.5 rounded-full bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300">
                {p.rol}
              </span>
            )}
          </span>
        </td>
        <td className="px-3 py-2.5 text-right tabular-nums font-medium dark:text-white">{formatPrecio(p.venta)}</td>
        <td className="px-3 py-2.5 text-right tabular-nums dark:text-gray-300 hidden sm:table-cell">{p.pedidos}</td>
        <td className="px-3 py-2.5 text-right tabular-nums dark:text-gray-300 hidden md:table-cell">
          {p.ticket != null ? formatPrecio(p.ticket) : '—'}
        </td>
        <td className="px-3 py-2.5 text-right tabular-nums dark:text-gray-300">{p.cobertura}</td>
        <td className="px-3 py-2.5 text-right tabular-nums dark:text-gray-300 hidden sm:table-cell">{p.clientes_nuevos}</td>
        <td className="px-3 py-2.5 text-right tabular-nums">
          {resumen.total > 0 ? (
            <span className="dark:text-gray-300">
              {resumen.cumplidas} de {resumen.total}
              {resumen.en_riesgo > 0 && (
                <span className="ml-1.5 text-xs text-rose-600 dark:text-rose-400">
                  · {resumen.en_riesgo} atrasado{resumen.en_riesgo === 1 ? '' : 's'}
                </span>
              )}
            </span>
          ) : (
            <span className="text-gray-400 text-xs">sin objetivos</span>
          )}
        </td>
      </tr>

      {/* Objetivos SIEMPRE visibles: son el motivo de esta pantalla. */}
      {preventistaId !== null && metas.length > 0 && (
        <tr className="border-b dark:border-gray-700">
          <td colSpan={7} className="px-3 pt-1 pb-3 bg-gray-50/60 dark:bg-gray-800/40">
            <div className="space-y-1 max-w-3xl">
              {metas.map(m => (
                <div key={m.id} className="flex items-start gap-2">
                  <div className="flex-1 min-w-0">
                    <BarraProgresoMeta meta={m} densa />
                  </div>
                  <div className="flex gap-0.5 shrink-0 pt-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="iconSm"
                      onClick={() => onEditarMeta(m, preventistaId)}
                      className="text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20"
                      aria-label={`Editar objetivo de ${p.nombre}`}
                      title="Editar objetivo"
                    >
                      <Pencil className="w-4 h-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="iconSm"
                      onClick={() => onEliminarMeta(m)}
                      disabled={eliminando}
                      className="text-red-500 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
                      aria-label={`Eliminar objetivo de ${p.nombre}`}
                      title="Eliminar objetivo"
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </td>
        </tr>
      )}

      {abierta && (
        <tr className="bg-gray-50/60 dark:bg-gray-800/60 border-b dark:border-gray-700">
          <td colSpan={7} className="px-3 py-3">
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <h4 className="text-sm font-semibold mb-1 dark:text-white">Por marca</h4>
                <ul className="text-sm space-y-0.5">
                  {p.por_marca.slice(0, 6).map(m => (
                    <li key={m.marca} className="flex justify-between gap-2">
                      <span className="text-gray-600 dark:text-gray-400 truncate">{m.marca}</span>
                      <span className="tabular-nums dark:text-gray-300 shrink-0">
                        {formatPrecio(m.venta)} · {m.unidades} u
                      </span>
                    </li>
                  ))}
                  {p.por_marca.length === 0 && <li className="text-gray-400">Sin ventas en el período</li>}
                </ul>
              </div>
              <div>
                <h4 className="text-sm font-semibold mb-1 dark:text-white">Por categoría</h4>
                <ul className="text-sm space-y-0.5">
                  {p.por_categoria.slice(0, 6).map(c => (
                    <li key={c.categoria} className="flex justify-between gap-2">
                      <span className="text-gray-600 dark:text-gray-400 truncate">{c.categoria}</span>
                      <span className="tabular-nums dark:text-gray-300 shrink-0">
                        {formatPrecio(c.venta)} · {c.unidades} u
                      </span>
                    </li>
                  ))}
                  {p.por_categoria.length === 0 && <li className="text-gray-400">Sin ventas en el período</li>}
                </ul>
                {/* #1727: la venta a empleados va aparte, con lo que dice la configuración. */}
                {(p.venta_empleados ?? 0) !== 0 && (
                  <p className="text-xs text-gray-600 dark:text-gray-300 mt-2">
                    Venta a clientes {formatPrecio(p.venta - (p.venta_empleados ?? 0))}
                    <br />
                    Venta a empleados {formatPrecio(p.venta_empleados ?? 0)}
                    <span className="text-gray-500 dark:text-gray-400"> · {textoVentaEmpleadosMetas(empleadosCuentaMetas)}</span>
                  </p>
                )}
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">
                  Margen comercial del período: {formatPrecio(p.margen_comercial)}
                </p>
                {/* #1289 y 1562-b6: el margen deja afuera esa venta, igual que el gerencial y Rentabilidad. */}
                {ventaSinCosto > 0 && (
                  <p className="text-xs text-amber-700 dark:text-amber-300 mt-1">
                    <span className="text-amber-500">△ </span>
                    {formatPrecio(ventaSinCosto)} de la venta son productos sin costo cargado: no entran en este margen.
                  </p>
                )}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
});

/** El mes siguiente (para prepararlo antes), el corriente y los 11 anteriores. */
function opcionesPeriodo(): Array<{ valor: string; label: string }> {
  const hoy = hoyArgentinaLocal();
  const actual = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-01`;
  return Array.from({ length: 13 }, (_, i) => {
    const valor = moverMes(actual, 1 - i);
    return { valor, label: `${nombreMes(valor)} ${valor.slice(0, 4)}` };
  });
}

const VistaMetasPreventistas = memo(function VistaMetasPreventistas({
  resultado,
  loading,
  periodo,
  onCambiarPeriodo,
  onAbrirObjetivos,
  onEditarMeta,
  onEliminarMeta,
  eliminando,
  copiarMesAnterior,
}: VistaMetasPreventistasProps) {
  const preventistas = resultado?.preventistas ?? [];
  const totalVenta = preventistas.reduce((t, p) => t + p.venta, 0);
  const totalNuevos = preventistas.reduce((t, p) => t + p.clientes_nuevos, 0);
  const totalCobertura = preventistas.reduce((t, p) => t + p.cobertura, 0);
  const totalObjetivos = preventistas.reduce((t, p) => t + (p.resumen_metas?.total ?? 0), 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-800 dark:text-white">Objetivos y rendimiento</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Sobre pedidos entregados, sin bonificaciones, por fecha de entrega. Los cargados antes del{' '}
            {METAS_POR_ENTREGA_DESDE} cuentan en el mes en que se cargaron.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={periodo}
            onChange={e => onCambiarPeriodo(e.target.value)}
            className="px-3 py-2 border rounded-lg bg-white dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm"
            aria-label="Mes"
          >
            {opcionesPeriodo().map(o => <option key={o.valor} value={o.valor}>{o.label}</option>)}
          </select>
          {copiarMesAnterior && (
            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={copiarMesAnterior.onCopiar}
              disabled={!copiarMesAnterior.disponible}
              className="gap-1.5"
            >
              <Copy className="w-4 h-4" />
              Copiar las de {copiarMesAnterior.mes}
            </Button>
          )}
          <Button
            type="button"
            variant="primary"
            size="md"
            onClick={onAbrirObjetivos}
            className="gap-1.5"
          >
            <Target className="w-4 h-4" />
            Cargar objetivos
          </Button>
        </div>
      </div>

      {copiarMesAnterior?.sinMetas && (
        <p className="text-sm text-gray-600 dark:text-gray-300">
          {copiarMesAnterior.mes.charAt(0).toUpperCase() + copiarMesAnterior.mes.slice(1)} no tiene objetivos para copiar.
        </p>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { icon: TrendingUp, label: 'Venta del mes', valor: formatPrecio(totalVenta) },
          { icon: Users, label: 'Clientes atendidos', valor: String(totalCobertura) },
          { icon: UserPlus, label: 'Clientes nuevos', valor: String(totalNuevos) },
          { icon: Target, label: 'Objetivos cargados', valor: String(totalObjetivos) },
        ].map(k => (
          <div key={k.label} className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-3">
            <p className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-1">
              <k.icon className="w-3.5 h-3.5" />
              {k.label}
            </p>
            <p className="text-lg font-semibold dark:text-white tabular-nums mt-0.5">{k.valor}</p>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 overflow-x-auto">
        {loading ? (
          <div className="flex justify-center py-16"><Loader2 className="w-6 h-6 animate-spin text-blue-600" /></div>
        ) : preventistas.length === 0 ? (
          <p className="text-center text-sm text-gray-500 dark:text-gray-400 py-12">
            No hay preventistas ni objetivos en esta sucursal.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-xs uppercase text-gray-500 dark:text-gray-400 border-b dark:border-gray-700">
              <tr>
                <th className="px-3 py-2 text-left font-medium">Preventista</th>
                <th className="px-3 py-2 text-right font-medium">Venta</th>
                <th className="px-3 py-2 text-right font-medium hidden sm:table-cell">Pedidos</th>
                <th className="px-3 py-2 text-right font-medium hidden md:table-cell">Ticket</th>
                <th className="px-3 py-2 text-right font-medium">Clientes</th>
                <th className="px-3 py-2 text-right font-medium hidden sm:table-cell">Nuevos</th>
                <th className="px-3 py-2 text-right font-medium">Objetivos</th>
              </tr>
            </thead>
            <SinVidrio.Provider value>
              <tbody>
                {preventistas.map(p => (
                  <FilaPreventista
                    key={p.preventista_id ?? 'sin-vendedor'}
                    p={p}
                    onEditarMeta={onEditarMeta}
                    onEliminarMeta={onEliminarMeta}
                    eliminando={eliminando}
                    empleadosCuentaMetas={resultado?.venta_empleados_cuenta_metas}
                  />
                ))}
              </tbody>
            </SinVidrio.Provider>
          </table>
        )}
      </div>
    </div>
  );
});

export default VistaMetasPreventistas;

import { memo } from 'react';
import { Target } from 'lucide-react';
import BarraProgresoMeta from '../metas/BarraProgresoMeta';
import type { AvanceMetasResultado } from '../../hooks/queries';
import { formatPrecio } from '../../utils/formatters';
import { textoVentaEmpleadosMetas } from '../../utils/ventaEmpleados';
import { nombreMes } from '../../utils/copiaMetas';
import { METAS_POR_ENTREGA_DESDE } from '../../utils/diaDeVenta'

export interface PanelMisMetasProps {
  avance: AvanceMetasResultado;
  /** Al preventista sin metas en el mes se le dice que todavía no se las cargaron. */
  avisarSinMetas?: boolean;
}

/**
 * Objetivos del mes del preventista, en su dashboard.
 *
 * OJO con dos cosas que confunden si no se dicen:
 *  - Las metas son SIEMPRE mensuales. El panel no reacciona a los chips de
 *    período del dashboard (hoy/semana/año), por eso lleva el mes escrito: si
 *    no, con el filtro en "Hoy" se lee "35%" y se entiende "35% de hoy".
 *  - La base es "pedidos entregados", distinta de la de "Mis métricas" (que
 *    cuenta todo lo no cancelado). Los números no coinciden y hay que decirlo,
 *    o el preventista desconfía de los dos.
 */
const PanelMisMetas = memo(function PanelMisMetas({ avance, avisarSinMetas = false }: PanelMisMetasProps) {
  // #1727 (M3): sin metas en el mes, el panel igual muestra la venta a empleados si la hay.
  const hayVentaEmpleados = !!avance?.venta_mes && avance.venta_mes.empleados !== 0;
  if (!avance?.metas?.length) {
    const conVenta = hayVentaEmpleados && avance?.venta_mes ? avance.venta_mes : null;
    if (!conVenta && !avisarSinMetas) return null;
    return (
      <section className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
        {conVenta && (
          <h2 className="font-semibold dark:text-white flex items-center gap-1.5 mb-2">
            <Target className="w-4 h-4 text-blue-600" />
            Mi venta de {nombreMes(avance.periodo)}
          </h2>
        )}
        {avisarSinMetas && (
          <p className={`text-sm text-gray-600 dark:text-gray-300 ${conVenta ? 'mb-3' : ''}`}>
            Todavía no tenés objetivos cargados para {nombreMes(avance.periodo)}.
          </p>
        )}
        {conVenta && <LineasVentaEmpleados ventaMes={conVenta} />}
      </section>
    );
  }

  const { resumen, metas, dias_transcurridos, dias_periodo } = avance;

  return (
    <section className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
        <h2 className="font-semibold dark:text-white flex items-center gap-1.5">
          <Target className="w-4 h-4 text-blue-600" />
          Mis objetivos de {nombreMes(avance.periodo)}
        </h2>
        <span className="text-sm text-gray-600 dark:text-gray-400">
          {resumen.cumplidas} de {resumen.total} cumplid{resumen.total === 1 ? 'o' : 'os'}
          {' · '}día {dias_transcurridos} de {dias_periodo}
        </span>
      </div>

      <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">
        Se cuentan los pedidos entregados en el mes, sin bonificaciones. Los cargados antes del{' '}
        {METAS_POR_ENTREGA_DESDE} cuentan en el mes en que se cargaron.
      </p>

      {/* #1727: la venta a empleados va aparte, con lo que dice la configuración. */}
      {hayVentaEmpleados && avance.venta_mes && <LineasVentaEmpleados ventaMes={avance.venta_mes} />}

      <div className="divide-y dark:divide-gray-700">
        {metas.map(meta => (
          <BarraProgresoMeta key={meta.id} meta={meta} />
        ))}
      </div>

      {avance.productos_sin_marca > 0 && (
        <p className="mt-3 text-xs px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300">
          Hay {avance.productos_sin_marca} productos sin marca cargada: los objetivos por
          marca todavía no los cuentan.
        </p>
      )}
    </section>
  );
});

/** #1727: «Venta a clientes $ X» y «Venta a empleados $ Y · no cuenta para metas». */
function LineasVentaEmpleados({ ventaMes }: { ventaMes: NonNullable<AvanceMetasResultado['venta_mes']> }) {
  return (
    <dl className="text-xs mb-3 space-y-0.5">
      <div className="flex justify-between gap-2">
        <dt className="text-gray-600 dark:text-gray-300">Venta a clientes</dt>
        <dd className="tabular-nums text-gray-800 dark:text-gray-100">{formatPrecio(ventaMes.clientes)}</dd>
      </div>
      <div className="flex justify-between gap-2">
        <dt className="text-gray-600 dark:text-gray-300">
          Venta a empleados
          <span className="text-gray-500 dark:text-gray-400"> · {textoVentaEmpleadosMetas(ventaMes.empleados_cuenta_metas)}</span>
        </dt>
        <dd className="tabular-nums text-gray-800 dark:text-gray-100">{formatPrecio(ventaMes.empleados)}</dd>
      </div>
    </dl>
  );
}

export default PanelMisMetas;

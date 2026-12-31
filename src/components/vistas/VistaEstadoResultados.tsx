import React, { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, ChevronDown, ChevronRight, Loader2, Scale } from 'lucide-react'
import { money, pct } from './reportes-gerenciales/formato'
import { linkAReportes } from '../../utils/paramsReporte'
import { etiquetaComprobante } from '../../utils/gastos'
import { etiquetaPuesto } from '../../utils/personal'
import { labelMotivo } from '../../utils/mermasMotivo'
import {
  avisosDeCarga,
  cantidadAviso,
  renglonesEstadoResultados,
  renglonesQueNoCierran,
  restaIvaYConsumo,
  rotuloGrupo,
  rotuloMes,
  type AperturaEerr,
  type EerrCompartidoItem,
  type EerrGasto,
  type EerrPeriodo,
  type EstadoResultados,
  type RenglonEerr,
} from '../../utils/estadoResultados'
import type { ComprobanteGasto } from '../../types/gastos'
import type { PuestoEmpleado } from '../../types/personal'

export interface VistaEstadoResultadosProps {
  datos: EstadoResultados | undefined
  cargando: boolean
  error: string | null
  mes: string
  meses: string[]
  onMes: (mes: string) => void
  sucursalId: number | null
  opcionesSucursal: Array<{ id: number | null; nombre: string }>
  onSucursal: (id: number | null) => void
}

const SELECT = 'px-3 py-2 rounded-lg border border-stone-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-sm text-stone-900 dark:text-white'

const pctOGuion = (x: number | null): string => (x === null ? '—' : pct(x))
// El % guardado de una sucursal (50, 33,33): como se tipeó, sin redondear a un decimal.
const porcentajeConComa = (x: number): string => x.toLocaleString('es-AR', { maximumFractionDigits: 2 })

/** El último día del mes de `ymd` ('YYYY-MM-01'). */
function ultimoDia(ymd: string): string {
  const [y, m] = ymd.split('-').map(Number)
  const d = new Date(Date.UTC(y, m, 0))
  return `${y}-${String(m).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

function fechaCorta(ymd: string | null): string {
  if (!ymd) return ''
  const [y, m, d] = ymd.slice(0, 10).split('-')
  return `${d}/${m}/${y}`
}

export default function VistaEstadoResultados({
  datos, cargando, error, mes, meses, onMes, sucursalId, opcionesSucursal, onSucursal,
}: VistaEstadoResultadosProps): React.ReactElement {
  const [abiertos, setAbiertos] = useState<Set<string>>(new Set())
  const filas = useMemo(() => (datos ? renglonesEstadoResultados(datos.actual, datos.anterior) : []), [datos])
  const noCierran = useMemo(() => [
    ...renglonesQueNoCierran(filas, 'actual'),
    ...renglonesQueNoCierran(filas, 'anterior'),
  ], [filas])

  const alternar = (id: string): void => {
    setAbiertos(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const avisos = useMemo(() => (datos ? avisosDeCarga(datos) : null), [datos])
  const valorSucursal = sucursalId === null ? 'red' : String(sucursalId)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-stone-900 dark:text-white flex items-center gap-2">
            <Scale className="w-5 h-5 text-stone-500" aria-hidden="true" />
            Estado de resultados
          </h1>
          <p className="text-sm text-stone-500 dark:text-stone-400">
            Un mes contra el anterior. Los % son sobre los ingresos (la venta neta de notas de crédito).
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <label className="text-sm text-stone-600 dark:text-stone-300 flex flex-col gap-1">
            Sucursal
            <select
              className={SELECT}
              value={valorSucursal}
              onChange={e => {
                const elegida = opcionesSucursal.find(o => (o.id === null ? 'red' : String(o.id)) === e.target.value)
                if (elegida) onSucursal(elegida.id)
              }}
            >
              {opcionesSucursal.map(o => (
                <option key={o.id ?? 'red'} value={o.id === null ? 'red' : String(o.id)}>{o.nombre}</option>
              ))}
            </select>
          </label>
          <label className="text-sm text-stone-600 dark:text-stone-300 flex flex-col gap-1">
            Mes
            <select className={SELECT} value={mes} onChange={e => onMes(e.target.value)}>
              {meses.map(m => <option key={m} value={m}>{rotuloMes(m)}</option>)}
            </select>
          </label>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 dark:bg-red-950/40 dark:border-red-900 p-4 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {cargando && !datos && (
        <div className="flex justify-center py-12"><Loader2 className="w-6 h-6 animate-spin text-stone-400" aria-label="Cargando" /></div>
      )}

      {datos && (
        <>
          {datos.meta.parcial && (
            <p className="text-sm text-stone-600 dark:text-stone-300">
              {rotuloMes(datos.meta.mes)} está en curso: los números son hasta hoy y el mes anterior va entero.
              {avisos?.enCurso && ` ${avisos.enCurso}`}
            </p>
          )}

          <AvisoAntesDeConfiar datos={datos} faltantes={avisos?.faltantes ?? []} />

          {noCierran.length > 0 && (
            <div role="alert" className="rounded-xl border border-red-200 bg-red-50 dark:bg-red-950/40 dark:border-red-900 p-4 text-sm text-red-700 dark:text-red-300">
              Estos subtotales no son la suma de sus renglones: {[...new Set(noCierran)].join(', ')}. Actualizá la app antes de usar el número.
            </div>
          )}

          <div className="overflow-x-auto bg-white dark:bg-gray-800 border border-stone-200/80 dark:border-gray-700 rounded-xl shadow-warm">
            {/* En el celular cada renglón va en dos líneas: el nombre arriba y los tres montos abajo, con su % al pie. */}
            <table className="block sm:table w-full text-sm">
              <thead className="block sm:table-header-group">
                <tr className="grid grid-cols-3 sm:table-row text-left text-xs text-stone-500 dark:text-stone-400 border-b border-stone-200 dark:border-gray-700">
                  <th className="col-span-3 px-4 pt-2 sm:py-2 font-medium">{datos.meta.sucursal_nombre}</th>
                  <th className="px-2 sm:px-3 py-2 font-medium text-right">{rotuloMes(datos.meta.mes)}</th>
                  <th className="hidden sm:table-cell px-3 py-2 font-medium text-right">%</th>
                  <th className="px-2 sm:px-3 py-2 font-medium text-right">{rotuloMes(datos.meta.mes_anterior)}</th>
                  <th className="hidden sm:table-cell px-3 py-2 font-medium text-right">%</th>
                  <th className="px-2 sm:px-3 py-2 font-medium text-right">Variación</th>
                </tr>
              </thead>
              <tbody className="block sm:table-row-group">
                {filas.map(f => (
                  <Renglon
                    key={f.id}
                    fila={f}
                    abierto={abiertos.has(f.id)}
                    onAlternar={() => alternar(f.id)}
                    datos={datos}
                    sucursalId={sucursalId}
                  />
                ))}
              </tbody>
            </table>
          </div>

          {restaIvaYConsumo(datos) && (
            <p className="text-xs text-stone-500 dark:text-stone-400">
              El IVA de las compras y de los gastos con factura A o M cuenta como costo sólo en esta pantalla, y el
              consumo interno también resta. Vale para todos los meses: los números de los meses anteriores también cambiaron.
              Si corregís una compra, cambia el IVA de los meses en que salió esa mercadería.
            </p>
          )}
        </>
      )}
    </div>
  )
}

function AvisoAntesDeConfiar({ datos, faltantes }: { datos: EstadoResultados; faltantes: string[] }): React.ReactElement | null {
  const delMesAnterior = cantidadAviso(datos.aviso) > 0
  if (!delMesAnterior && faltantes.length === 0) return null
  return (
    <section
      aria-label="Antes de confiar en el número"
      className="rounded-xl border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-900 p-4 text-sm text-amber-900 dark:text-amber-200 space-y-2"
    >
      <h2 className="font-semibold flex items-center gap-2">
        <AlertTriangle className="w-4 h-4" aria-hidden="true" />
        Antes de confiar en el número
      </h2>
      {faltantes.length > 0 && (
        <ul className="list-disc pl-5 space-y-0.5 font-medium">
          {faltantes.map(f => <li key={f}>{f}</li>)}
        </ul>
      )}
      {delMesAnterior && (
        <>
          <p>
            Esto se cargó en {rotuloMes(datos.meta.mes_anterior)} y todavía no en {rotuloMes(datos.meta.mes)}.
            Si ya se pagó, falta cargarlo; si no corresponde este mes, el número está bien.
          </p>
          <ul className="list-disc pl-5 space-y-0.5">
            {datos.aviso.gastos.map(g => (
              <li key={`g-${g.rubro_id}-${g.sucursal_id ?? 'c'}`}>
                {g.rubro} ({rotuloGrupo(g.grupo)}, {g.compartido ? 'compartido' : g.sucursal}): {money(g.monto_anterior)} el mes anterior
              </li>
            ))}
            {datos.aviso.personal.map(p => (
              <li key={`p-${p.empleado_id}`}>
                Sueldo de {p.empleado} ({p.compartido ? 'de las dos sucursales' : p.sucursal}): {money(p.monto_anterior)} el mes anterior
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

function Renglon({ fila, abierto, onAlternar, datos, sucursalId }: {
  fila: RenglonEerr
  abierto: boolean
  onAlternar: () => void
  datos: EstadoResultados
  sucursalId: number | null
}): React.ReactElement {
  const resaltado = fila.nivel === 'subtotal' || fila.nivel === 'total'
  const clase = fila.nivel === 'total'
    ? 'font-semibold bg-stone-100 dark:bg-gray-900/60 border-t-2 border-stone-300 dark:border-gray-600'
    : fila.nivel === 'subtotal'
      ? 'font-semibold bg-stone-50 dark:bg-gray-900/30 border-t border-stone-200 dark:border-gray-700'
      : `border-t border-stone-100 dark:border-gray-700/50 ${fila.nivel === 'informativo' ? 'italic' : ''}`
  return (
    <>
      <tr className={`grid grid-cols-3 sm:table-row ${clase}`}>
        <td className="col-span-3 px-4 pt-2 sm:py-2 text-stone-900 dark:text-white">
          {fila.apertura ? (
            <button
              type="button"
              onClick={onAlternar}
              aria-expanded={abierto}
              className="flex items-center gap-1 text-left hover:underline"
            >
              {abierto ? <ChevronDown className="w-4 h-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="w-4 h-4 shrink-0" aria-hidden="true" />}
              {fila.label}
            </button>
          ) : (
            <span className={resaltado ? '' : 'pl-5'}>{fila.label}</span>
          )}
          {fila.nota && <span className={`block text-xs font-normal text-stone-500 dark:text-stone-400 ${resaltado ? '' : 'pl-5'}`}>{fila.nota}</span>}
        </td>
        <Monto valor={fila.actual} pct={fila.pctActual} />
        <Porcentaje valor={fila.pctActual} />
        <Monto valor={fila.anterior} pct={fila.pctAnterior} />
        <Porcentaje valor={fila.pctAnterior} />
        <Monto valor={fila.variacion} />
      </tr>
      {abierto && fila.apertura && (
        <tr className="block sm:table-row">
          <td colSpan={6} className="block sm:table-cell px-4 sm:px-6 pb-4 pt-1 bg-stone-50/60 dark:bg-gray-900/20">
            <div className="overflow-x-auto">
              <Apertura apertura={fila.apertura} p={datos.actual} datos={datos} sucursalId={sucursalId} />
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

function Monto({ valor, pct: porcentaje }: { valor: number; pct?: number | null }): React.ReactElement {
  return (
    <td className={`px-2 sm:px-3 pt-0.5 pb-2 sm:py-2 text-right tabular-nums whitespace-nowrap text-xs sm:text-sm ${valor < 0 ? 'text-red-700 dark:text-red-400' : ''}`}>
      {money(valor)}
      {porcentaje !== undefined && (
        <span className="block sm:hidden font-normal text-stone-500 dark:text-stone-400" aria-hidden="true">{pctOGuion(porcentaje)}</span>
      )}
    </td>
  )
}

/** La columna del %: en el celular va al pie de su monto. */
function Porcentaje({ valor }: { valor: number | null }): React.ReactElement {
  return (
    <td className="hidden sm:table-cell px-3 py-2 text-right tabular-nums text-stone-500 dark:text-stone-400">{pctOGuion(valor)}</td>
  )
}

const TABLA = 'w-full text-xs mt-2'
const TH = 'text-left font-medium text-stone-500 dark:text-stone-400 py-1 pr-2 sm:pr-3'
const TD = 'py-1 pr-2 sm:pr-3 text-stone-800 dark:text-stone-200'
// En el celular la apertura deja el nombre y los montos: lo demás va al pie del nombre (`Pie`).
const ANCHA = 'hidden sm:table-cell'
const TDN = 'py-1 pr-2 sm:pr-3 text-right tabular-nums text-stone-800 dark:text-stone-200'

function Vacio({ children }: { children: React.ReactNode }): React.ReactElement {
  return <p className="text-xs text-stone-500 dark:text-stone-400 mt-2">{children}</p>
}

// El server manda los códigos de la base: se leen con los mismos rótulos que Gastos y Personal.
const comprobante = (g: EerrGasto): string =>
  [etiquetaComprobante(g.comprobante as ComprobanteGasto), g.comprobante_numero].filter(Boolean).join(' ')
const puesto = (codigo: string | null): string => (codigo ? etiquetaPuesto(codigo as PuestoEmpleado) : '')
// En lo compartido, el detalle de un gasto es lo que se escribió; el de lo del personal, el puesto.
const detalle = (it: EerrCompartidoItem): string | null => (it.tipo === 'gasto' ? it.detalle : puesto(it.detalle))
const cuota = (g: EerrGasto): string => (g.cuotas > 1 ? `${g.cuota} de ${g.cuotas}` : '')
const reparto = (it: EerrCompartidoItem): string =>
  it.reparto.map(r => `${r.sucursal ?? `#${r.sucursal_id}`} ${porcentajeConComa(r.porcentaje)} %`).join(' · ')

function notaIibb(s: EerrPeriodo['ingresos_brutos']['sucursales'][number]): string {
  if (s.pago_real_cargado) return 'Ya se cargó el pago real (va en Impuestos)'
  return s.alicuota === 0 ? 'Sin alícuota en Configuración' : ''
}

function Pie({ children }: { children: React.ReactNode }): React.ReactElement {
  return <span className="block sm:hidden font-normal text-stone-500 dark:text-stone-400">{children}</span>
}

function GastosConIva({ datos }: { datos: EstadoResultados }): React.ReactElement | null {
  return restaIvaYConsumo(datos) ? <Vacio>Los gastos con factura A o M van con su IVA y sin las percepciones.</Vacio> : null
}

function Apertura({ apertura, p, datos, sucursalId }: {
  apertura: AperturaEerr
  p: EerrPeriodo
  datos: EstadoResultados
  sucursalId: number | null
}): React.ReactElement {
  const desde = datos.meta.mes
  const hasta = ultimoDia(datos.meta.mes)
  const nombreSuc = (id: number): string => p.ingresos_brutos.sucursales.find(x => x.sucursal_id === id)?.sucursal ?? `#${id}`

  switch (apertura.tipo) {
    case 'ingresos':
      return (
        <div className="text-xs text-stone-700 dark:text-stone-300 mt-2 space-y-1">
          <p>
            {p.ingresos.pedidos} {p.ingresos.pedidos === 1 ? 'pedido entregado' : 'pedidos entregados'} en el mes
            {p.ingresos.notas_credito_n > 0 && <> y {p.ingresos.notas_credito_n} {p.ingresos.notas_credito_n === 1 ? 'nota de crédito' : 'notas de crédito'}</>}.
            Sin el cargo de envío, que va aparte.
          </p>
          <Link className="text-blue-700 dark:text-blue-400 hover:underline" to={linkAReportes({ tab: 'clientes', desde, hasta, sucursalId })}>
            Ver la venta por cliente en Reportes
          </Link>
        </div>
      )
    case 'margen':
      return p.margen_bruto.categorias.length === 0 ? <Vacio>Sin venta en el mes.</Vacio> : (
        <table className={TABLA}>
          <thead><tr><th className={TH}>Rubro</th><th className={`${TH} text-right`}>Venta</th><th className={`${TH} text-right`}>Margen</th><th className={`${TH} text-right`}>Sin costo</th></tr></thead>
          <tbody>
            {p.margen_bruto.categorias.map(c => (
              <tr key={c.categoria}>
                <td className={TD}>{c.categoria}</td>
                <td className={TDN}>{money(c.venta)}</td>
                <td className={TDN}>{money(c.margen_comercial)}</td>
                <td className={TDN}>{money(c.venta_sin_costo ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )
    case 'bonificaciones':
      return p.margen_bruto.bonif_promos.length === 0 ? <Vacio>Sin bonificaciones en el mes.</Vacio> : (
        <table className={TABLA}>
          <thead><tr><th className={TH}>Promoción</th><th className={TH}>Producto</th><th className={`${TH} text-right`}>Unidades</th><th className={`${TH} text-right`}>Costo</th></tr></thead>
          <tbody>
            {p.margen_bruto.bonif_promos.map((b, i) => (
              <tr key={`${b.promocion}-${b.producto}-${i}`}>
                <td className={TD}>{b.promocion}</td><td className={TD}>{b.producto}</td>
                <td className={TDN}>{b.unidades}</td><td className={TDN}>{money(b.costo)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )
    case 'mermas':
      return p.contribucion.mermas_motivo.length === 0 ? <Vacio>Sin mermas en el mes.</Vacio> : (
        <table className={TABLA}>
          <thead><tr><th className={TH}>Motivo</th><th className={`${TH} text-right`}>Unidades</th><th className={`${TH} text-right`}>Costo</th></tr></thead>
          <tbody>
            {p.contribucion.mermas_motivo.map(m => (
              <tr key={`${m.motivo}-${m.clasificacion}`}><td className={TD}>{labelMotivo(m.motivo)}</td><td className={TDN}>{m.unidades}</td><td className={TDN}>{money(m.costo)}</td></tr>
            ))}
          </tbody>
        </table>
      )
    case 'comisiones':
      return p.contribucion.comisiones_por_vendedor.length === 0 ? <Vacio>Sin comisiones en el mes.</Vacio> : (
        <table className={TABLA}>
          <thead><tr><th className={TH}>Vendedor</th><th className={`${TH} text-right`}>Base</th><th className={`${TH} text-right`}>Comisión</th></tr></thead>
          <tbody>
            {p.contribucion.comisiones_por_vendedor.map((c, i) => (
              <tr key={c.id ?? `sin-${i}`}><td className={TD}>{c.nombre}</td><td className={TDN}>{money(c.base)}</td><td className={TDN}>{money(c.comision)}</td></tr>
            ))}
          </tbody>
        </table>
      )
    case 'ingresos_brutos':
      return p.ingresos_brutos.sucursales.length === 0 ? <Vacio>Sin sucursales en el alcance.</Vacio> : (
        <table className={TABLA}>
          <thead><tr><th className={TH}>Sucursal</th><th className={`${TH} text-right`}>Ingresos</th><th className={`${TH} text-right`}>Alícuota</th><th className={`${TH} text-right`}>Estimado</th><th className={`${TH} ${ANCHA}`}></th></tr></thead>
          <tbody>
            {p.ingresos_brutos.sucursales.map(s => (
              <tr key={s.sucursal_id}>
                <td className={TD}>{s.sucursal}<Pie>{notaIibb(s)}</Pie></td>
                <td className={TDN}>{money(s.base)}</td>
                <td className={TDN}>{String(s.alicuota).replace('.', ',')} %</td>
                <td className={TDN}>{money(s.monto)}</td>
                <td className={`${TD} ${ANCHA}`}>{notaIibb(s)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )
    case 'personal':
      return p.personal.empleados.length === 0 ? <Vacio>Sin sueldos en el mes.</Vacio> : (
        <table className={TABLA}>
          <thead><tr><th className={TH}>Empleado</th><th className={TH}>Puesto</th><th className={`${TH} text-right`}>Sueldo</th></tr></thead>
          <tbody>
            {p.personal.empleados.map(e => (
              <tr key={e.empleado_id}><td className={TD}>{e.empleado}</td><td className={TD}>{puesto(e.puesto)}</td><td className={TDN}>{money(e.monto)}</td></tr>
            ))}
          </tbody>
        </table>
      )
    case 'aguinaldo_premios': {
      const empleados = p.aguinaldo_premios?.empleados ?? []
      return empleados.length === 0 ? <Vacio>Sin aguinaldos ni premios en el mes.</Vacio> : (
        <table className={TABLA}>
          <thead><tr><th className={TH}>Empleado</th><th className={`${TH} ${ANCHA}`}>Puesto</th><th className={`${TH} text-right`}>Aguinaldo</th><th className={`${TH} text-right`}>Premio</th></tr></thead>
          <tbody>
            {empleados.map(e => (
              <tr key={`${e.empleado_id}-${e.sucursal_id}`}>
                <td className={TD}>{e.empleado}<Pie>{puesto(e.puesto)}</Pie></td>
                <td className={`${TD} ${ANCHA}`}>{puesto(e.puesto)}</td>
                <td className={TDN}>{money(e.aguinaldo)}</td>
                <td className={TDN}>{money(e.premio)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )
    }
    case 'grupo': {
      const g = p.gastos.grupos.find(x => x.grupo === apertura.grupo)
      if (!g || g.rubros.length === 0) return <Vacio>Sin gastos de {rotuloGrupo(apertura.grupo)} este mes.</Vacio>
      return (
        <>
          <table className={TABLA}>
            <thead><tr><th className={TH}>Rubro / gasto</th><th className={`${TH} ${ANCHA}`}>Fecha</th><th className={`${TH} ${ANCHA}`}>Comprobante</th><th className={`${TH} ${ANCHA}`}>Cuota</th><th className={`${TH} text-right`}>Monto</th></tr></thead>
            <tbody>
              {g.rubros.map(r => (
                <React.Fragment key={r.rubro_id}>
                  <tr className="font-semibold"><td className={TD}>{r.rubro}</td><td className={ANCHA} colSpan={3} /><td className={TDN}>{money(r.total)}</td></tr>
                  {r.gastos.map(x => (
                    <tr key={`${x.gasto_id}-${x.cuota}`}>
                      <td className={`${TD} pl-4`}>{x.observacion || x.vehiculo || `Gasto #${x.gasto_id}`}{sucursalId === null ? ` · ${nombreSuc(x.sucursal_id)}` : ''}
                        <Pie>{[fechaCorta(x.fecha), comprobante(x), cuota(x) && `cuota ${cuota(x)}`].filter(Boolean).join(' · ')}</Pie>
                      </td>
                      <td className={`${TD} ${ANCHA}`}>{fechaCorta(x.fecha)}</td>
                      <td className={`${TD} ${ANCHA}`}>{comprobante(x)}</td>
                      <td className={`${TD} ${ANCHA}`}>{cuota(x)}</td>
                      <td className={TDN}>{money(x.monto)}</td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
          <GastosConIva datos={datos} />
        </>
      )
    }
    case 'compartidos':
      return (
        <div className="space-y-3">
          <p className="text-xs text-stone-700 dark:text-stone-300 mt-2">
            Total compartido del mes: {money(p.compartidos.total)}. Cada gasto se reparte con el % que se fijó al cargarlo, y cada
            sueldo, aguinaldo o premio con el % de la ficha del empleado vigente ese mes. La diferencia del redondeo la absorbe la sucursal de menor número.
          </p>
          {p.compartidos.items.length === 0 ? <Vacio>Sin gastos ni personal compartido este mes.</Vacio> : (
            <table className={TABLA}>
              <thead><tr><th className={TH}>Concepto</th><th className={`${TH} ${ANCHA}`}>Grupo</th><th className={`${TH} ${ANCHA}`}>Reparto</th><th className={`${TH} text-right`}>Total</th><th className={`${TH} text-right`}>Le toca</th></tr></thead>
              <tbody>
                {p.compartidos.items.map((it, i) => (
                  <tr key={`${it.tipo}-${it.ref_id ?? `x${i}`}-${it.cuota ?? 0}`}>
                    <td className={TD}>
                      {it.concepto}{it.detalle ? ` · ${detalle(it)}` : ''}{it.cuotas && it.cuotas > 1 ? ` (cuota ${it.cuota} de ${it.cuotas})` : ''}
                      <Pie>{rotuloGrupo(it.grupo)} · {reparto(it)}</Pie>
                    </td>
                    <td className={`${TD} ${ANCHA}`}>{rotuloGrupo(it.grupo)}</td>
                    <td className={`${TD} ${ANCHA}`}>{reparto(it)}</td>
                    <td className={TDN}>{money(it.monto)}</td>
                    <td className={TDN}>{money(it.parte)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <GastosConIva datos={datos} />
        </div>
      )
  }
}

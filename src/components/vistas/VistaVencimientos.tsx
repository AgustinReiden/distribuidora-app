/**
 * VistaVencimientos
 *
 * El panel donde se trabaja lo que está por vencer (migs 223/224/225).
 *
 * ES UNA PANTALLA OPERATIVA, NO UN REPORTE
 * ----------------------------------------
 * Por eso vive en el menú y no como una pestaña de Reportes: acá no se viene a
 * mirar un número, se viene a decidir qué se liquida, qué se bonifica y qué se
 * da de baja. La acción está en la misma fila que el dato.
 *
 * LO VENCIDO NO BLOQUEA NADA
 * --------------------------
 * Un lote vencido se pinta en rojo y aparece primero, pero el producto se sigue
 * pudiendo vender. Es una decisión de negocio: una fecha mal tipeada no puede
 * frenar la operación de una distribuidora, y la corrección tiene su camino
 * propio en la ficha del producto.
 *
 * La baja va por `dar_de_baja_lote`, que escribe la merma con motivo
 * 'vencimiento' y recién después toca el stock. Un lote que todavía no venció
 * también se puede dar de baja (rotura, pérdida), pero con el motivo escrito:
 * la merma va como 'decomiso' (una pérdida) con ese texto (#1558, 1558-b6). El costo lo congela solo el
 * trigger de la mig 119, así que la pérdida queda valorizada sin que esta
 * pantalla tenga que saber nada de costos.
 *
 * DOS SALIDAS, NO UNA
 * -------------------
 * "Dar de baja" es una **pérdida**; "Devolver al proveedor" es un **crédito**:
 * el proveedor se lleva lo vencido y lo acredita contra la factura de compra.
 * Van por RPCs distintas a propósito — la devolución no escribe en
 * `mermas_stock`, porque contar como merma algo que el proveedor paga ensucia la
 * valorización (issue #564). La segunda sólo existe para los lotes que vinieron
 * de una factura: un lote manual no tiene compra contra la cual acreditar, y la
 * RPC lo rechaza con ese mismo mensaje.
 */
import { useMemo, useState } from 'react'
import { z } from 'zod'
import { AlertTriangle, CalendarClock, Check, Loader2, PackageX, RefreshCw, Undo2, X } from 'lucide-react'
import { Button } from '../ui/Button'
import { CampoNumero } from '../ui/CampoNumero'
import { leerEntero, numeroConMiles } from '../../utils/normalizarNumero'
import Paginacion from '../layout/Paginacion'
import QueryErrorState from '../layout/QueryErrorState'
import type { LoteReporte } from '../../hooks/queries/useLotesQuery'
import { bajaDeLotePideMotivo, estadoVencimiento, formatearFechaVencimiento } from '../../utils/vencimientos'
import type { EstadoVencimiento } from '../../utils/vencimientos'
import BadgeVencimiento from '../vencimientos/BadgeVencimiento'
import { fechaLocalISO, formatPrecio } from '../../utils/formatters'
import { motivoFechaNotaCompra } from '../../utils/fechaNotaCompra'
import CampoFechaNotaCompra from '../compras/CampoFechaNotaCompra'
import { textoEnMedidaFactura, type RazonRenglonNC } from '../../utils/notaCredito'

// Schema CO-LOCADO a propósito (no en `lib/schemas.ts`): si viviera en ese chunk
// compartido, un bundle viejo del PWA validaría contra un schema desincronizado
// y tiraría "Invalid input" sin ningún error de chunk. Acá la validación viaja
// SIEMPRE en el mismo chunk que esta vista, que es lazy.
//
// `loteId` se valida con `z.coerce.string()`: `producto_lotes.id` es bigint y
// PostgREST lo devuelve como NUMBER en runtime — con `z.string()` el número
// fallaría el chequeo de tipo base. La cantidad es entera: la RPC rechaza
// fracciones porque `cantidad_restante` y `nota_credito_items.cantidad` son
// integer.
//
// Se exporta SÓLO para el test unitario; debe seguir co-locado acá.
// eslint-disable-next-line react-refresh/only-export-components
export const devolucionProveedorSchema = z.object({
  loteId: z.coerce.string().min(1, { message: 'Falta el lote' }),
  cantidad: z.coerce
    .number({ error: 'La cantidad debe ser un número' })
    .int({ message: 'La cantidad debe ser un número entero' })
    .positive({ message: 'La cantidad debe ser mayor a 0' }),
  numeroNota: z.string().trim().min(1, { message: 'Falta el número de la nota de crédito' }),
  motivo: z.string().trim().optional(),
})

type Filtro = 'todos' | 'vencido' | 'critico' | 'alerta'

const FILTROS: { clave: Filtro; label: string }[] = [
  { clave: 'todos', label: 'Todos' },
  { clave: 'vencido', label: 'Vencidos' },
  { clave: 'critico', label: 'Urgentes' },
  { clave: 'alerta', label: 'Por vencer' },
]

const ITEMS_PER_PAGE = 20

export interface VistaVencimientosProps {
  lotes: LoteReporte[]
  cargando: boolean
  /**
   * La query falló y no hay nada que mostrar: va el error, no el "No hay
   * vencimientos cargados". "Reintentar" es `onRefrescar`: es el mismo refetch.
   */
  error?: boolean
  refrescando: boolean
  diasAlerta: number
  diasCritico: number
  /** Mismo gate para las dos acciones: las dos RPCs exigen admin o encargado. */
  puedeDarDeBaja: boolean
  darDeBajaPendiente: boolean
  devolucionPendiente: boolean
  onRefrescar: () => void
  /**
   * `motivo` va sólo cuando el lote todavía no venció: la RPC lo exige para dar
   * de baja un lote vigente (rotura, pérdida; #1558, 1558-b6).
   */
  onDarDeBaja: (loteId: number, cantidad: number, motivo?: string) => Promise<void>
  onDevolverAlProveedor: (
    loteId: number,
    cantidad: number,
    numeroNota: string,
    motivo: string,
    /** La fecha del papel (AAAA-MM-DD): el mes en el que resta. */
    fecha: string,
  ) => Promise<void>
  /** Hasta qué día del mes entra una nota del mes anterior, para quien no es admin. Sin valor (admin), sin ese tope. */
  diasMesAnteriorNota?: number | null
  /** La fecha de la compra del lote cuya devolución está abierta: la nota no puede ser anterior. */
  fechaCompra?: { compraId: number; fecha: string } | null
  nombreSucursal?: string | null
  /**
   * 1590-c (#1590): la compra del lote cuya devolución está abierta (null al
   * cerrarla), para que el container lea lo que le queda por acreditar.
   */
  onCompraDevolucion?: (compraId: number | null) => void
  /**
   * Lo que le queda por acreditar a esa compra, si tiene tope (un ajuste vigente:
   * `restanteDevolucionCompra`). null = sin tope, o todavía sin leer.
   */
  restanteCompra?: { compraId: number; restante: number } | null
  /** #1775: el lote cuya devolución está abierta (null al cerrarla), para leer en qué medida vino. */
  onLoteDevolucion?: (lote: { compraId: number; productoId: number } | null) => void
  /** La medida de la factura de ese producto en esa compra; `razon` null = 1:1 o mezcla. */
  razonLote?: { compraId: number; productoId: number; razon: RazonRenglonNC | null } | null
}

export default function VistaVencimientos({
  lotes,
  cargando,
  error,
  refrescando,
  diasAlerta,
  diasCritico,
  puedeDarDeBaja,
  darDeBajaPendiente,
  devolucionPendiente,
  onRefrescar,
  onDarDeBaja,
  onDevolverAlProveedor,
  nombreSucursal,
  onCompraDevolucion,
  restanteCompra,
  onLoteDevolucion,
  razonLote,
  diasMesAnteriorNota = null,
  fechaCompra = null,
}: VistaVencimientosProps) {
  const [filtro, setFiltro] = useState<Filtro>('todos')
  const [paginaActual, setPaginaActual] = useState(1)
  /** Lote con el formulario de baja abierto. */
  const [dandoDeBaja, setDandoDeBaja] = useState<number | null>(null)
  const [cantidadBaja, setCantidadBaja] = useState('')
  /** El motivo de la baja de un lote que todavía no venció, y su error. */
  const [motivoBaja, setMotivoBaja] = useState('')
  const [errorBaja, setErrorBaja] = useState('')
  /** Lote con el formulario de devolución abierto. Excluyente con el de baja. */
  const [devolviendo, setDevolviendo] = useState<number | null>(null)
  const [cantidadDevolucion, setCantidadDevolucion] = useState('')
  const [numeroNota, setNumeroNota] = useState('')
  const [motivoDevolucion, setMotivoDevolucion] = useState('')
  const [errorDevolucion, setErrorDevolucion] = useState('')
  const [fechaNota, setFechaNota] = useState('')
  const reglaFechaNota = (lote: LoteReporte) => ({
    fechaCompra: fechaCompra?.compraId === lote.compra_id ? fechaCompra?.fecha : null,
    diasMesAnterior: diasMesAnteriorNota,
  })

  // El estado se calcula acá y no viene de la RPC: la regla vive en
  // src/utils/vencimientos.ts, en un solo lugar. Ver el encabezado de ese
  // archivo para por qué tampoco se usa el `dias_restantes` del servidor.
  const conEstado = useMemo(
    () =>
      lotes.map(l => ({
        lote: l,
        estado: estadoVencimiento(l.fecha_vencimiento, diasAlerta, diasCritico),
      })),
    [lotes, diasAlerta, diasCritico],
  )

  const conteos = useMemo(() => {
    const acc: Record<EstadoVencimiento, number> = { vencido: 0, critico: 0, alerta: 0, ok: 0 }
    for (const { estado } of conEstado) acc[estado] += 1
    return acc
  }, [conEstado])

  const visibles = useMemo(
    () => (filtro === 'todos' ? conEstado : conEstado.filter(c => c.estado === filtro)),
    [conEstado, filtro],
  )

  // Pagination. La query trae todos los lotes del horizonte: se pagina acá,
  // sobre la lista ya filtrada, así el total que cuenta Paginacion es el del
  // filtro de estado.
  const totalPaginas = Math.ceil(visibles.length / ITEMS_PER_PAGE)
  // Dar de baja o devolver el último lote de la última página achica la lista:
  // la página guardada puede quedar más allá del final. Se recorta en vez de
  // mostrar una página vacía y sin control para volver.
  const pagina = Math.min(paginaActual, Math.max(1, totalPaginas))
  const visiblesPaginados = useMemo(() => {
    const inicio = (pagina - 1) * ITEMS_PER_PAGE
    return visibles.slice(inicio, inicio + ITEMS_PER_PAGE)
  }, [visibles, pagina])

  // Los umbrales llegan por props: no hay un handler donde volver a la página
  // 1 cuando cambian (reclasifican los lotes y por lo tanto las páginas). Se
  // detecta durante el render, que es como React pide ajustar estado a partir
  // de una prop sin pasar por un efecto.
  const [umbralesVistos, setUmbralesVistos] = useState({ diasAlerta, diasCritico })
  if (umbralesVistos.diasAlerta !== diasAlerta || umbralesVistos.diasCritico !== diasCritico) {
    setUmbralesVistos({ diasAlerta, diasCritico })
    setPaginaActual(1)
  }

  function elegirFiltro(clave: Filtro) {
    setFiltro(clave)
    setPaginaActual(1)
  }

  async function confirmarBaja(lote: LoteReporte) {
    // Un entero, con los miles que pone el campo (B20, D17); con coma no es una cantidad.
    const cantidad = leerEntero(cantidadBaja) ?? NaN
    if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > lote.cantidad_restante) return
    if (bajaDeLotePideMotivo(lote.fecha_vencimiento)) {
      const motivo = motivoBaja.trim()
      if (!motivo) {
        setErrorBaja('Este lote todavía no venció: escribí el motivo de la baja (rotura, pérdida…).')
        return
      }
      await onDarDeBaja(lote.lote_id, cantidad, motivo)
    } else {
      await onDarDeBaja(lote.lote_id, cantidad)
    }
    cerrarBaja()
  }

  function cerrarBaja() {
    setDandoDeBaja(null)
    setCantidadBaja('')
    setMotivoBaja('')
    setErrorBaja('')
  }

  function abrirDevolucion(lote: LoteReporte) {
    cerrarBaja()
    setDevolviendo(lote.lote_id)
    onCompraDevolucion?.(lote.compra_id)
    onLoteDevolucion?.(lote.compra_id == null ? null : { compraId: lote.compra_id, productoId: lote.producto_id })
    setCantidadDevolucion(numeroConMiles(Number(lote.cantidad_restante)))
    setNumeroNota('')
    setFechaNota(fechaLocalISO())
    setMotivoDevolucion('')
    setErrorDevolucion('')
  }

  function cerrarDevolucion() {
    if (devolviendo !== null) {
      onCompraDevolucion?.(null)
      onLoteDevolucion?.(null)
    }
    setDevolviendo(null)
    setCantidadDevolucion('')
    setNumeroNota('')
    setMotivoDevolucion('')
    setErrorDevolucion('')
  }

  async function confirmarDevolucion(lote: LoteReporte) {
    const parsed = devolucionProveedorSchema.safeParse({
      loteId: lote.lote_id,
      // Los miles que pone el campo (B20): «1.200» son 1200; lo que no es un entero lo rechaza el schema.
      cantidad: leerEntero(cantidadDevolucion) ?? cantidadDevolucion,
      numeroNota,
      motivo: motivoDevolucion,
    })
    if (!parsed.success) {
      setErrorDevolucion(parsed.error.issues[0]?.message ?? 'Datos inválidos')
      return
    }
    if (parsed.data.cantidad > lote.cantidad_restante) {
      setErrorDevolucion(`El lote tiene ${lote.cantidad_restante} unidades`)
      return
    }
    setErrorDevolucion('')
    // El motivo ya está en rojo debajo del campo.
    if (motivoFechaNotaCompra(fechaNota, reglaFechaNota(lote)) !== null) return
    await onDevolverAlProveedor(
      lote.lote_id,
      parsed.data.cantidad,
      parsed.data.numeroNota,
      parsed.data.motivo ?? '',
      fechaNota,
    )
    cerrarDevolucion()
  }

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h1 className="text-xl font-semibold flex items-center gap-2 dark:text-white">
            <CalendarClock className="w-5 h-5 text-indigo-600" aria-hidden="true" />
            Vencimientos
          </h1>
          <p className="text-sm text-stone-500 dark:text-gray-400">
            {nombreSucursal ? `${nombreSucursal} · ` : ''}
            Rojo a {diasCritico} días, amarillo a {diasAlerta}. Se configura en Configuración.
          </p>
        </div>
        <Button
          type="button"
          onClick={onRefrescar}
          disabled={refrescando}
          variant="secondary"
          size="sm"
        >
          <RefreshCw className={`w-4 h-4 ${refrescando ? 'animate-spin' : ''}`} aria-hidden="true" />
          Actualizar
        </Button>
      </div>

      <div className="flex flex-wrap gap-2 mb-4">
        {FILTROS.map(f => {
          const n = f.clave === 'todos' ? conEstado.length : conteos[f.clave]
          return (
            <button
              key={f.clave}
              type="button"
              onClick={() => elegirFiltro(f.clave)}
              className={`px-3 py-1.5 rounded-lg text-sm border transition-colors ${
                filtro === f.clave
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'border-stone-200 text-stone-600 hover:bg-stone-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700'
              }`}
            >
              {f.label} <span className="opacity-70">({n})</span>
            </button>
          )
        })}
      </div>

      {cargando ? (
        <div className="flex justify-center py-12">
          <Loader2 className="w-6 h-6 animate-spin text-stone-400" aria-hidden="true" />
        </div>
      ) : error ? (
        <QueryErrorState onRetry={onRefrescar} />
      ) : visibles.length === 0 ? (
        <div className="text-center py-12 text-stone-500 dark:text-gray-400">
          <PackageX className="w-10 h-10 mx-auto mb-2 opacity-40" aria-hidden="true" />
          {conEstado.length === 0 ? (
            <>
              <p>No hay vencimientos cargados.</p>
              <p className="text-sm">
                Se cargan al registrar la factura de compra, o a mano desde la ficha del producto.
              </p>
            </>
          ) : (
            <p>Nada en esta categoría.</p>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-stone-500 dark:text-gray-400 border-b dark:border-gray-700">
                <th className="text-left py-2 pr-2">Producto</th>
                <th className="text-left py-2 px-2 w-28">Vence</th>
                <th className="text-left py-2 px-2 w-40">Estado</th>
                <th className="text-right py-2 px-2 w-24">Quedan</th>
                <th className="text-right py-2 px-2 w-24">Stock</th>
                <th className="py-2 pl-2 w-44"></th>
              </tr>
            </thead>
            <tbody>
              {visiblesPaginados.map(({ lote, estado }) => (
                <tr
                  key={lote.lote_id}
                  className={`border-b dark:border-gray-700 ${
                    estado === 'vencido' ? 'bg-red-50/60 dark:bg-red-900/10' : ''
                  }`}
                >
                  <td className="py-2 pr-2 dark:text-gray-200">
                    <span className="font-medium">{lote.producto_nombre}</span>
                    {lote.producto_codigo && (
                      <span className="ml-1 text-xs text-stone-400">{lote.producto_codigo}</span>
                    )}
                    {lote.bolsa_producto > 0 && (
                      <span
                        className="block text-xs text-stone-400 dark:text-gray-500"
                        title="Unidades del producto que no están en ningún lote: salen antes que este"
                      >
                        + {lote.bolsa_producto} u. sin vencimiento cargado
                      </span>
                    )}
                  </td>
                  <td className="py-2 px-2 font-mono text-xs dark:text-gray-300">
                    {formatearFechaVencimiento(lote.fecha_vencimiento)}
                  </td>
                  <td className="py-2 px-2">
                    <BadgeVencimiento
                      fecha={lote.fecha_vencimiento}
                      diasAlerta={diasAlerta}
                      diasCritico={diasCritico}
                    />
                  </td>
                  <td className="py-2 px-2 text-right tabular-nums dark:text-gray-200">
                    <strong>{lote.cantidad_restante}</strong>
                    <span className="text-stone-400"> / {lote.cantidad}</span>
                  </td>
                  <td className="py-2 px-2 text-right tabular-nums text-stone-500 dark:text-gray-400">
                    {lote.stock_producto}
                  </td>
                  <td className="py-2 pl-2 text-right">
                    {dandoDeBaja === lote.lote_id ? (
                      <span className="inline-flex flex-col items-end gap-1">
                        {/* Un lote que todavía no venció se da de baja con el
                            motivo escrito (rotura, pérdida): lo pide la RPC
                            (#1558, 1558-b6). El vencido no lo pide. */}
                        {bajaDeLotePideMotivo(lote.fecha_vencimiento) && (
                          <>
                            <input
                              type="text"
                              value={motivoBaja}
                              onChange={e => { setMotivoBaja(e.target.value); setErrorBaja('') }}
                              aria-label="Motivo de la baja"
                              placeholder="Motivo (rotura, pérdida…)"
                              className="w-44 px-2 py-1 border rounded text-sm dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                            />
                            {errorBaja && (
                              <span className="text-xs text-red-600 dark:text-red-400" role="alert">
                                {errorBaja}
                              </span>
                            )}
                          </>
                        )}
                        <span className="inline-flex items-center gap-1">
                          <CampoNumero
                            entero
                            value={cantidadBaja}
                            onChange={setCantidadBaja}
                            aria-label="Unidades a dar de baja"
                            className="w-16 px-2 py-1 border rounded text-sm text-right dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                          />
                          <button
                            type="button"
                            onClick={() => void confirmarBaja(lote)}
                            disabled={darDeBajaPendiente}
                            aria-label="Confirmar la baja"
                            className="p-1 text-green-600 hover:text-green-700 disabled:opacity-50"
                          >
                            {darDeBajaPendiente
                              ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                              : <Check className="w-4 h-4" aria-hidden="true" />}
                          </button>
                          <button
                            type="button"
                            onClick={cerrarBaja}
                            aria-label="Cancelar la baja"
                            className="p-1 text-stone-400 hover:text-stone-600"
                          >
                            <X className="w-4 h-4" aria-hidden="true" />
                          </button>
                        </span>
                      </span>
                    ) : devolviendo === lote.lote_id ? (
                      // El mini formulario de la devolución, con lo que
                      // la nota de crédito necesita y la baja no pide: cuántas
                      // unidades se lleva el proveedor, con qué número y fecha
                      // de nota y por qué. El costo NO se pide — lo resuelve la
                      // RPC desde la factura de origen, que es la única que lo
                      // sabe.
                      <span className="inline-flex flex-col items-end gap-1">
                        <CampoNumero
                          entero
                          value={cantidadDevolucion}
                          onChange={setCantidadDevolucion}
                          aria-label="Unidades a devolver al proveedor"
                          placeholder="Unidades"
                          className="w-28 px-2 py-1 border rounded text-sm text-right dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                        />
                        {/* #1775 (decisión 4): la devolución va en unidades de stock; si la compra
                            trajo el producto en otra medida, se muestra a cuánto equivale. */}
                        {razonLote?.razon
                          && razonLote.compraId === lote.compra_id
                          && razonLote.productoId === lote.producto_id
                          && (leerEntero(cantidadDevolucion) ?? 0) > 0 && (
                          <span data-testid="devolucion-equivalencia" className="text-xs text-stone-600 dark:text-gray-400">
                            {textoEnMedidaFactura(leerEntero(cantidadDevolucion)!, razonLote.razon)}
                          </span>
                        )}
                        <input
                          type="text"
                          value={numeroNota}
                          onChange={e => setNumeroNota(e.target.value)}
                          aria-label="Número de la nota de crédito"
                          placeholder="N° de NC"
                          className="w-28 px-2 py-1 border rounded text-sm dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                        />
                        <span className="inline-flex max-w-[16rem] flex-col items-end text-right">
                          <CampoFechaNotaCompra
                            value={fechaNota}
                            onChange={setFechaNota}
                            {...reglaFechaNota(lote)}
                            labelClassName="text-xs text-stone-600 dark:text-gray-400"
                            className="px-2 py-1 border rounded text-sm dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                          />
                        </span>
                        <input
                          type="text"
                          value={motivoDevolucion}
                          onChange={e => setMotivoDevolucion(e.target.value)}
                          aria-label="Motivo de la devolución"
                          placeholder="Motivo (opcional)"
                          className="w-28 px-2 py-1 border rounded text-sm dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                        />
                        {errorDevolucion && (
                          <span className="text-xs text-red-600 dark:text-red-400" role="alert">
                            {errorDevolucion}
                          </span>
                        )}
                        {/* 1590-c: si la compra ya tiene un ajuste, la devolución no
                            puede pasar lo que le queda. Es un aviso: el server la mide
                            con el importe neto de los descuentos de la factura. */}
                        {restanteCompra && restanteCompra.compraId === lote.compra_id && (
                          <span
                            data-testid="devolucion-restante-compra"
                            className="max-w-[16rem] text-right text-xs text-stone-600 dark:text-gray-400"
                          >
                            Le quedan {formatPrecio(restanteCompra.restante)} por acreditar en su compra (su total
                            menos las notas que ya tiene, contando los ajustes). Al guardar, el sistema mide la
                            devolución con el importe neto de los descuentos de la factura y avisa si no entra.
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void confirmarDevolucion(lote)}
                            disabled={devolucionPendiente}
                            aria-label="Confirmar la devolución al proveedor"
                            className="p-1 text-green-600 hover:text-green-700 disabled:opacity-50"
                          >
                            {devolucionPendiente
                              ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                              : <Check className="w-4 h-4" aria-hidden="true" />}
                          </button>
                          <button
                            type="button"
                            onClick={cerrarDevolucion}
                            aria-label="Cancelar la devolución al proveedor"
                            className="p-1 text-stone-400 hover:text-stone-600"
                          >
                            <X className="w-4 h-4" aria-hidden="true" />
                          </button>
                        </span>
                      </span>
                    ) : (
                      puedeDarDeBaja && (
                        <span className="inline-flex flex-col items-end gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              cerrarDevolucion()
                              cerrarBaja()
                              setDandoDeBaja(lote.lote_id)
                              setCantidadBaja(numeroConMiles(Number(lote.cantidad_restante)))
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs border rounded text-red-700 border-red-200 hover:bg-red-50 dark:text-red-300 dark:border-red-800 dark:hover:bg-red-900/20"
                          >
                            <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                            Dar de baja
                          </button>
                          {/* Sólo para los lotes que vinieron de una factura: un
                              lote manual no tiene compra contra la cual
                              acreditar y la RPC lo rechazaría. */}
                          {lote.compra_id != null && (
                            <button
                              type="button"
                              onClick={() => abrirDevolucion(lote)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs border rounded text-indigo-700 border-indigo-200 hover:bg-indigo-50 dark:text-indigo-300 dark:border-indigo-800 dark:hover:bg-indigo-900/20"
                            >
                              <Undo2 className="w-3 h-3" aria-hidden="true" />
                              Devolver al proveedor
                            </button>
                          )}
                        </span>
                      )
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Paginacion
        paginaActual={pagina}
        totalPaginas={totalPaginas}
        onPageChange={setPaginaActual}
        totalItems={visibles.length}
        itemsLabel="lotes"
      />

      {conteos.vencido > 0 && (
        <p className="mt-4 text-xs text-stone-500 dark:text-gray-400">
          Los lotes vencidos <strong>no</strong> bloquean la venta: el producto se sigue pudiendo
          cargar en un pedido. <strong>Dar de baja</strong> descuenta el stock y lo registra como
          merma por vencimiento, con su costo: es una pérdida.{' '}
          <strong>Devolver al proveedor</strong> también descuenta el stock, pero lo registra como
          nota de crédito contra la factura de compra y <strong>no</strong> como merma: la
          mercadería que el proveedor acredita no es una pérdida.
        </p>
      )}
    </div>
  )
}

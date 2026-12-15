import React, { useState, useMemo, FormEvent, ChangeEvent } from 'react'
import { z } from 'zod'
import { X, ArrowLeftRight, ArrowDown, ArrowUp, FileText, Search, Package, AlertTriangle, User as UserIcon } from 'lucide-react'
import { useZodValidation } from '../../hooks/useZodValidation'
import { formatPrecio } from '../../utils/formatters'
import NumberInput from '../ui/NumberInput'
import { Button } from '../ui/Button'
import { esProductoOperativo } from '../../utils/productosOperativos'
import type { ClienteDB, ProductoDB } from '../../types'
import { RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles'
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo'
import { EnCapa } from '../ui/vidrio'

export type MotivoCambio = 'vencimiento' | 'rotura' | 'mal_estado' | 'erroneo' | 'otro'

// Schema CO-LOCADO a propósito (no en lib/schemas.ts): si viviera en ese chunk
// compartido, un deploy podía dejar el schema viejo cacheado en el PWA y
// desincronizarlo de las opciones que muestra este modal — el motivo nuevo
// 'mal_estado' daba "Invalid input" validado contra un enum viejo. Acá la
// validación viaja SIEMPRE en el mismo chunk que la UI: no pueden desfasarse.
// Las opciones del enum deben coincidir con MOTIVOS_CAMBIO / MotivoCambio.
//
// Los ids se validan con z.coerce.string(): clientes.id y productos.id son
// bigint en Postgres y PostgREST los devuelve como NUMBER en runtime (los hooks
// useClientesQuery/useProductosQuery no los stringifican, a diferencia de
// pedidos/promos). Con z.string() el número fallaba el chequeo de tipo base y
// devolvía "Invalid input" — por eso el cambio nunca se pudo cargar. coerce
// normaliza number→string; '' (sin selección) sigue fallando el .min(1).
//
// Se exporta SÓLO para el test unitario de regresión; debe seguir co-locado acá
// (mover el schema reintroduce el riesgo de chunk desincronizado del PWA).
// eslint-disable-next-line react-refresh/only-export-components
export const modalCambioProductoSchema = z.object({
  clienteId: z.coerce.string().min(1, { message: 'Debe seleccionar un cliente' }),
  productoDevueltoId: z.coerce.string().min(1, { message: 'Debe seleccionar el producto a devolver' }),
  cantidadDevuelta: z.coerce
    .number({ error: 'La cantidad debe ser un número' })
    .int({ message: 'La cantidad debe ser un número entero' })
    .positive({ message: 'La cantidad debe ser mayor a 0' }),
  productoEntregadoId: z.coerce.string().min(1, { message: 'Debe seleccionar el producto a entregar' }),
  cantidadEntregada: z.coerce
    .number({ error: 'La cantidad debe ser un número' })
    .int({ message: 'La cantidad debe ser un número entero' })
    .positive({ message: 'La cantidad debe ser mayor a 0' }),
  observaciones: z.string().optional(),
  // vencimiento/rotura/mal_estado → el devuelto se da de baja; erroneo/otro →
  // reingresa. Se permite el mismo producto (caso vencimiento: mismo fresco).
  motivo: z.enum(['vencimiento', 'rotura', 'mal_estado', 'erroneo', 'otro']).default('erroneo'),
})

export interface CambioProductoSaveData {
  clienteId: string
  productoDevueltoId: string
  cantidadDevuelta: number
  productoEntregadoId: string
  cantidadEntregada: number
  observaciones: string
  motivo: MotivoCambio
}

/** Motivos del cambio y si el producto devuelto reingresa al stock (igual que
 *  la entrega con salvedad: vencimiento/rotura se dan de baja). */
const MOTIVOS_CAMBIO: Array<{ value: MotivoCambio; label: string; reingresa: boolean }> = [
  { value: 'erroneo', label: 'Cambio común (producto en buen estado)', reingresa: true },
  { value: 'vencimiento', label: 'Producto vencido', reingresa: false },
  { value: 'rotura', label: 'Producto roto / dañado', reingresa: false },
  { value: 'mal_estado', label: 'Producto en mal estado (húmedo, feo, con hongos…)', reingresa: false },
  { value: 'otro', label: 'Otro', reingresa: true },
]

export interface ModalCambioProductoProps {
  clientes: ClienteDB[]
  productos: ProductoDB[]
  onSave: (data: CambioProductoSaveData) => Promise<void>
  onClose: () => void
  /**
   * 'standalone' (default): cambio de dep\u00F3sito, ajusta el stock al registrar.
   * 'enRuta': crea una parada de cambio en el recorrido; el ajuste ocurre cuando
   * el chofer la completa. Solo cambia textos/t\u00EDtulo.
   */
  modo?: 'standalone' | 'enRuta'
  /** Si viene, el cliente queda fijo (no se puede buscar/cambiar). */
  clienteFijo?: ClienteDB | null
}

function normalizar(s: string | null | undefined): string {
  return (s || '').replace(/[\s\u00A0]+/g, ' ').trim().toLowerCase()
}

export default function ModalCambioProducto({
  clientes,
  productos,
  onSave,
  onClose,
  modo = 'standalone',
  clienteFijo = null,
}: ModalCambioProductoProps): React.ReactElement {
  // B20: los campos de número en rojo frenan el guardado.
  const ilegibles = useRegistroIlegibles()
  const { validate } = useZodValidation(modalCambioProductoSchema)

  const enRuta = modo === 'enRuta'

  const [clienteId, setClienteId] = useState<string>(clienteFijo?.id ?? '')
  const [busquedaCliente, setBusquedaCliente] = useState<string>(
    clienteFijo ? (clienteFijo.nombre_fantasia || clienteFijo.razon_social || '') : '',
  )

  const [productoDevueltoId, setProductoDevueltoId] = useState<string>('')
  const [busquedaDevuelto, setBusquedaDevuelto] = useState<string>('')
  const [cantidadDevuelta, setCantidadDevuelta] = useState<number | string>(1)

  const [productoEntregadoId, setProductoEntregadoId] = useState<string>('')
  const [busquedaEntregado, setBusquedaEntregado] = useState<string>('')
  const [cantidadEntregada, setCantidadEntregada] = useState<number | string>(1)

  const [observaciones, setObservaciones] = useState<string>('')
  const [motivo, setMotivo] = useState<MotivoCambio>('erroneo')
  const [guardando, setGuardando] = useState<boolean>(false)
  const [error, setError] = useState<string>('')

  const motivoSeleccionado = MOTIVOS_CAMBIO.find(m => m.value === motivo) ?? MOTIVOS_CAMBIO[0]

  const clienteSeleccionado = useMemo(
    () => clientes.find(c => c.id === clienteId) || null,
    [clientes, clienteId],
  )

  const productoDevuelto = useMemo(
    () => productos.find(p => p.id === productoDevueltoId) || null,
    [productos, productoDevueltoId],
  )

  const productoEntregado = useMemo(
    () => productos.find(p => p.id === productoEntregadoId) || null,
    [productos, productoEntregadoId],
  )

  const clientesFiltrados = useMemo<ClienteDB[]>(() => {
    if (busquedaCliente.length < 2) return []
    const q = normalizar(busquedaCliente)
    const cuit = busquedaCliente.replace(/[-\s]/g, '')
    return clientes.filter(c =>
      normalizar(c.nombre_fantasia).includes(q) ||
      normalizar(c.razon_social).includes(q) ||
      normalizar(c.direccion).includes(q) ||
      (c.cuit || '').includes(cuit) ||
      String(c.codigo || '').includes(busquedaCliente.trim())
    ).slice(0, 8)
  }, [clientes, busquedaCliente])

  // Se permite el MISMO producto en ambos lados (caso vencimiento: el cliente
  // devuelve el vencido y recibe el mismo producto fresco), así que no se excluye.
  // El que se ENTREGA sale del depósito: sólo productos operativos (un
  // desactivado no se ofrece). El DEVUELTO puede ser uno desactivado: es lo que
  // el cliente ya tiene, y rechazarlo sería rechazar la devolución.
  const filtrarProductos = (busqueda: string, soloOperativos: boolean): ProductoDB[] => {
    const termino = normalizar(busqueda)
    if (!termino) return []
    return productos
      .filter(p => !soloOperativos || esProductoOperativo(p))
      .filter(p =>
        normalizar(p.nombre).includes(termino) ||
        normalizar(p.codigo).includes(termino),
      )
      .slice(0, 8)
  }

  const productosDevueltoFiltrados = useMemo(
    () => filtrarProductos(busquedaDevuelto, false),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [productos, busquedaDevuelto],
  )

  const productosEntregadoFiltrados = useMemo(
    () => filtrarProductos(busquedaEntregado, true),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [productos, busquedaEntregado],
  )

  const cantDevNum = typeof cantidadDevuelta === 'string' ? parseInt(cantidadDevuelta) || 0 : cantidadDevuelta
  const cantEntNum = typeof cantidadEntregada === 'string' ? parseInt(cantidadEntregada) || 0 : cantidadEntregada

  const stockEntregadoInsuficiente =
    productoEntregado != null && cantEntNum > productoEntregado.stock

  const diferencia = useMemo(() => {
    const d = (productoEntregado?.precio || 0) * cantEntNum
            - (productoDevuelto?.precio || 0) * cantDevNum
    return Number.isFinite(d) ? d : 0
  }, [productoEntregado, productoDevuelto, cantEntNum, cantDevNum])

  const handleSeleccionarCliente = (c: ClienteDB) => {
    setClienteId(c.id)
    setBusquedaCliente(c.nombre_fantasia || c.razon_social || '')
  }

  const handleSeleccionarDevuelto = (p: ProductoDB) => {
    setProductoDevueltoId(p.id)
    setBusquedaDevuelto(p.nombre)
  }

  const handleSeleccionarEntregado = (p: ProductoDB) => {
    setProductoEntregadoId(p.id)
    setBusquedaEntregado(p.nombre)
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault()
    if (ilegibles.hay) return
    setError('')

    const result = validate({
      clienteId,
      productoDevueltoId,
      cantidadDevuelta: cantDevNum,
      productoEntregadoId,
      cantidadEntregada: cantEntNum,
      observaciones,
      motivo,
    })
    if (!result.success) {
      // Usar result.errors (fresco): getFirstError() leería el estado `errors`
      // del hook que aún no se actualizó en este tick y mostraría el genérico.
      setError(Object.values(result.errors)[0] || 'Error de validación')
      return
    }

    if (stockEntregadoInsuficiente) {
      setError(`Stock insuficiente del producto a entregar (${productoEntregado?.stock} disponibles)`)
      return
    }

    setGuardando(true)
    try {
      await onSave({
        clienteId: result.data.clienteId,
        productoDevueltoId: result.data.productoDevueltoId,
        cantidadDevuelta: result.data.cantidadDevuelta,
        productoEntregadoId: result.data.productoEntregadoId,
        cantidadEntregada: result.data.cantidadEntregada,
        observaciones: result.data.observaciones || '',
        motivo: result.data.motivo,
      })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al registrar el cambio')
    } finally {
      setGuardando(false)
    }
  }

  const submitDeshabilitado = guardando
    || ilegibles.hay
    || !clienteId
    || !productoDevueltoId
    || !productoEntregadoId
    || cantDevNum <= 0
    || cantEntNum <= 0
    || stockEntregadoInsuficiente

  return (
    <EnCapa.Provider value>
      <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
          {/* Header */}
          <div className="flex items-center justify-between p-4 border-b dark:border-gray-700 sticky top-0 bg-white dark:bg-gray-800 z-10">
            <div className="flex items-center gap-2">
              <div className="p-2 bg-indigo-100 dark:bg-indigo-900/30 rounded-lg">
                <ArrowLeftRight className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-gray-800 dark:text-white">
                  {enRuta ? 'Cambio/devolución en la ruta' : 'Cambio de productos'}
                </h2>
                <p className="text-sm text-gray-500">
                  {enRuta
                    ? 'Se agrega como parada; el stock se ajusta al completarla'
                    : 'El cliente devuelve uno y se le entrega otro'}
                </p>
              </div>
            </div>
            <Button variant="ghost" size="iconSm" onClick={onClose} aria-label="Cerrar">
              <X className="w-5 h-5" />
            </Button>
          </div>

  <RegistroIlegiblesContext.Provider value={ilegibles.registro}>
          <form onSubmit={handleSubmit} className="p-4 space-y-4">
            {/* Cliente */}
            <div className="relative">
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                <UserIcon className="w-4 h-4 inline mr-1" />
                Cliente *
              </label>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4" aria-hidden="true" />
                <input
                  type="text"
                  value={busquedaCliente}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => {
                    setBusquedaCliente(e.target.value)
                    setClienteId('')
                  }}
                  disabled={!!clienteFijo}
                  placeholder="Buscar por nombre, razón social o CUIT..."
                  className="w-full pl-10 pr-3 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-indigo-500 dark:bg-gray-700 dark:text-white disabled:bg-gray-100 dark:disabled:bg-gray-900 disabled:text-gray-500"
                />
              </div>
              {!clienteFijo && !clienteId && clientesFiltrados.length > 0 && (
                <ul className="absolute z-20 mt-1 w-full bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg shadow-lg max-h-56 overflow-auto">
                  {clientesFiltrados.map(c => (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => handleSeleccionarCliente(c)}
                        className="w-full px-3 py-2 text-left hover:bg-gray-100 dark:hover:bg-gray-700 text-sm"
                      >
                        <p className="font-medium text-gray-800 dark:text-white">{c.nombre_fantasia || c.razon_social}</p>
                        <p className="text-xs text-gray-500">{c.direccion}{c.cuit ? ` · CUIT ${c.cuit}` : ''}</p>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {clienteSeleccionado && (
                <p className="mt-1 text-xs text-gray-500">
                  Saldo actual: <span className="font-semibold">{formatPrecio(clienteSeleccionado.saldo_cuenta || 0)}</span>
                </p>
              )}
            </div>

            {/* Producto a devolver */}
            <div className="relative border border-green-200 dark:border-green-800 rounded-lg p-3 bg-green-50/50 dark:bg-green-900/10">
              <label className="block text-sm font-medium text-green-700 dark:text-green-400 mb-1">
                <ArrowDown className="w-4 h-4 inline mr-1" />
                Producto que devuelve el cliente (entra al depósito) *
              </label>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4" aria-hidden="true" />
                <input
                  type="text"
                  value={busquedaDevuelto}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => {
                    setBusquedaDevuelto(e.target.value)
                    setProductoDevueltoId('')
                  }}
                  placeholder="Buscar por nombre o código..."
                  className="w-full pl-10 pr-3 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-green-500 dark:bg-gray-700 dark:text-white"
                />
              </div>
              {!productoDevueltoId && productosDevueltoFiltrados.length > 0 && (
                <ul className="absolute z-20 mt-1 left-3 right-3 bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg shadow-lg max-h-56 overflow-auto">
                  {productosDevueltoFiltrados.map(p => (
                    <li key={p.id}>
                      <button
                        type="button"
                        onClick={() => handleSeleccionarDevuelto(p)}
                        className="w-full px-3 py-2 text-left hover:bg-gray-100 dark:hover:bg-gray-700 text-sm"
                      >
                        <p className="font-medium text-gray-800 dark:text-white">{p.nombre}</p>
                        <p className="text-xs text-gray-500">
                          {p.codigo ? `Código: ${p.codigo} · ` : ''}Stock: {p.stock} · {formatPrecio(p.precio)}
                        </p>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {productoDevuelto && (
                <div className="mt-2 flex items-center gap-3 p-2 bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg">
                  <Package className="w-5 h-5 text-gray-400" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-800 dark:text-white truncate">{productoDevuelto.nombre}</p>
                    <p className="text-xs text-gray-500">
                      Precio: {formatPrecio(productoDevuelto.precio)} · Stock actual: {productoDevuelto.stock}
                    </p>
                  </div>
                  <NumberInput
                    integer
                    min={1}
                    motivoVacio="Poné una cantidad"
                    commitOnChange
                    value={Number(cantidadDevuelta) || 0}
                    onChange={(n) => setCantidadDevuelta(n)}
                    className="w-20 px-2 py-1 border dark:border-gray-600 rounded text-right dark:bg-gray-700 dark:text-white"
                    aria-label="Cantidad devuelta"
                  />
                </div>
              )}
            </div>

            {/* Producto a entregar */}
            <div className="relative border border-red-200 dark:border-red-800 rounded-lg p-3 bg-red-50/50 dark:bg-red-900/10">
              <label className="block text-sm font-medium text-red-700 dark:text-red-400 mb-1">
                <ArrowUp className="w-4 h-4 inline mr-1" />
                Producto que se entrega al cliente (sale del depósito) *
              </label>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4" aria-hidden="true" />
                <input
                  type="text"
                  value={busquedaEntregado}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => {
                    setBusquedaEntregado(e.target.value)
                    setProductoEntregadoId('')
                  }}
                  placeholder="Buscar por nombre o código..."
                  className="w-full pl-10 pr-3 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-red-500 dark:bg-gray-700 dark:text-white"
                />
              </div>
              {!productoEntregadoId && productosEntregadoFiltrados.length > 0 && (
                <ul className="absolute z-20 mt-1 left-3 right-3 bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg shadow-lg max-h-56 overflow-auto">
                  {productosEntregadoFiltrados.map(p => (
                    <li key={p.id}>
                      <button
                        type="button"
                        onClick={() => handleSeleccionarEntregado(p)}
                        className="w-full px-3 py-2 text-left hover:bg-gray-100 dark:hover:bg-gray-700 text-sm"
                      >
                        <p className="font-medium text-gray-800 dark:text-white">{p.nombre}</p>
                        <p className="text-xs text-gray-500">
                          {p.codigo ? `Código: ${p.codigo} · ` : ''}Stock: {p.stock} · {formatPrecio(p.precio)}
                        </p>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {productoEntregado && (
                <div className="mt-2 flex items-center gap-3 p-2 bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg">
                  <Package className="w-5 h-5 text-gray-400" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-800 dark:text-white truncate">{productoEntregado.nombre}</p>
                    <p className="text-xs text-gray-500">
                      Precio: {formatPrecio(productoEntregado.precio)} · Stock actual: {productoEntregado.stock}
                    </p>
                  </div>
                  <NumberInput
                    integer
                    min={1}
                    max={productoEntregado.stock}
                    motivoMax={`Hay ${productoEntregado.stock} en stock`}
                    motivoVacio="Poné una cantidad"
                    commitOnChange
                    value={Number(cantidadEntregada) || 0}
                    onChange={(n) => setCantidadEntregada(n)}
                    className="w-20 px-2 py-1 border dark:border-gray-600 rounded text-right dark:bg-gray-700 dark:text-white"
                    aria-label="Cantidad entregada"
                  />
                </div>
              )}
              {stockEntregadoInsuficiente && (
                <p className="mt-2 text-xs text-red-600 dark:text-red-400 flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3" />
                  Stock insuficiente. Disponible: {productoEntregado?.stock}
                </p>
              )}
            </div>

            {/* Diferencia de precio */}
            {productoDevuelto && productoEntregado && cantDevNum > 0 && cantEntNum > 0 && (
              <div className={`p-3 rounded-lg border ${
                diferencia > 0
                  ? 'bg-orange-50 dark:bg-orange-900/20 border-orange-200 dark:border-orange-800'
                  : diferencia < 0
                  ? 'bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-800'
                  : 'bg-gray-50 dark:bg-gray-900 border-gray-200 dark:border-gray-700'
              }`}>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-gray-700 dark:text-gray-300">Diferencia de precio</span>
                  <span className={`text-base font-semibold ${
                    diferencia > 0
                      ? 'text-orange-700 dark:text-orange-400'
                      : diferencia < 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-gray-700 dark:text-gray-300'
                  }`}>
                    {formatPrecio(diferencia)}
                  </span>
                </div>
                <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
                  {diferencia > 0
                    ? 'Es sólo informativa: no va a la cuenta del cliente. Si hay que cobrarla, hacé un pedido.'
                    : diferencia < 0
                    ? 'Es sólo informativa: no queda saldo a favor del cliente.'
                    : 'El cambio no afecta la cuenta corriente.'}
                </p>
              </div>
            )}

            {/* Motivo del cambio: define si el producto devuelto reingresa al stock */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Motivo del cambio
              </label>
              <select
                value={motivo}
                onChange={(e: ChangeEvent<HTMLSelectElement>) => setMotivo(e.target.value as MotivoCambio)}
                className="w-full px-3 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-indigo-500 dark:bg-gray-700 dark:text-white"
              >
                {MOTIVOS_CAMBIO.map(m => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </select>
              <div className={`mt-2 p-2 rounded-lg flex items-start gap-2 text-sm border ${
                motivoSeleccionado.reingresa
                  ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800'
                  : 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800'
              }`}>
                <AlertTriangle className={`w-4 h-4 mt-0.5 flex-shrink-0 ${motivoSeleccionado.reingresa ? 'text-green-600' : 'text-red-600'}`} />
                <span className={motivoSeleccionado.reingresa ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}>
                  {motivoSeleccionado.reingresa
                    ? 'El producto devuelto reingresa al stock (canje); el entregado sale del stock.'
                    : 'El producto devuelto NO reingresa al stock (se da de baja como merma); el entregado sale del stock.'}
                </span>
              </div>
            </div>

            {/* Observaciones */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                <FileText className="w-4 h-4 inline mr-1" />
                Observaciones
              </label>
              <textarea
                value={observaciones}
                onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setObservaciones(e.target.value)}
                placeholder="Detalle del motivo, condición del producto devuelto, etc."
                rows={3}
                className="w-full px-4 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-indigo-500 dark:bg-gray-700 dark:text-white"
              />
            </div>

            {/* Error */}
            {error && (
              <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
              </div>
            )}

            {/* Botones */}
            {/* N4/T2: dice por qué está frenado el Guardar y lleva al campo en rojo. */}
            <AvisoCamposEnRojo className="mb-2" />
            <div className="flex gap-3 pt-2">
              <Button type="button" variant="secondary" size="md" onClick={onClose} className="flex-1">
                Cancelar
              </Button>
              <Button type="submit" variant="primary" size="md" disabled={submitDeshabilitado} className="flex-1">
                {guardando ? (
                  <span className="animate-pulse">{enRuta ? 'Agregando...' : 'Registrando...'}</span>
                ) : (
                  <>
                    <ArrowLeftRight className="w-4 h-4" />
                    {enRuta ? 'Agregar a la ruta' : 'Registrar cambio'}
                  </>
                )}
              </Button>
            </div>
          </form>
      </RegistroIlegiblesContext.Provider>
        </div>
      </div>
    </EnCapa.Provider>
  )
}

/**
 * Modal para registrar salvedad en un item de pedido
 * Usado por transportistas y admin cuando un item no puede ser entregado
 */
import React, { useRef, useState, FormEvent, ChangeEvent } from 'react'
import { X, AlertTriangle, Package, FileText, AlertCircle, Gift, Minus, Plus, Layers } from 'lucide-react'
import { Button } from '../ui/Button'
import { MOTIVOS_SALVEDAD_LABELS, MOTIVOS_SALVEDAD_DEVUELVEN_STOCK } from '../../lib/schemas'
import { useSimularSalvedadPromoImpactoQuery, useSimularSalvedadesComboImpactoQuery } from '../../hooks/queries'
import { useRequestIdPersistente } from '../../hooks/useRequestIdPersistente'
import NumberInput from '../ui/NumberInput'
import { formatPrecio } from '../../utils/formatters'
import {
  cambioDelTotal,
  combosRotos,
  esLineaDeCombo,
  motivoRompeCombo,
  productosQueSalen,
  recargoTotal,
} from '../../utils/comboSalvedad'
import type { PedidoItemDB, MotivoSalvedad, RegistrarSalvedadResult } from '../../types'
import { RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles'
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo'
import { EnCapa } from '../ui/vidrio'

interface MotivoOption {
  value: MotivoSalvedad;
  label: string;
  descripcion: string;
  devuelveStock: boolean;
}

const MOTIVOS_SALVEDAD: MotivoOption[] = [
  {
    value: 'faltante_stock',
    label: MOTIVOS_SALVEDAD_LABELS.faltante_stock,
    descripcion: 'No habia stock suficiente al cargar',
    devuelveStock: MOTIVOS_SALVEDAD_DEVUELVEN_STOCK.has('faltante_stock')
  },
  {
    value: 'producto_danado',
    label: MOTIVOS_SALVEDAD_LABELS.producto_danado,
    descripcion: 'El producto se danio durante el transporte',
    devuelveStock: MOTIVOS_SALVEDAD_DEVUELVEN_STOCK.has('producto_danado')
  },
  {
    value: 'cliente_rechaza',
    label: MOTIVOS_SALVEDAD_LABELS.cliente_rechaza,
    descripcion: 'El cliente no acepto el producto',
    devuelveStock: MOTIVOS_SALVEDAD_DEVUELVEN_STOCK.has('cliente_rechaza')
  },
  {
    value: 'error_pedido',
    label: MOTIVOS_SALVEDAD_LABELS.error_pedido,
    descripcion: 'Error en la toma del pedido',
    devuelveStock: MOTIVOS_SALVEDAD_DEVUELVEN_STOCK.has('error_pedido')
  },
  {
    value: 'producto_vencido',
    label: MOTIVOS_SALVEDAD_LABELS.producto_vencido,
    descripcion: 'El producto esta vencido o proximo a vencer',
    devuelveStock: MOTIVOS_SALVEDAD_DEVUELVEN_STOCK.has('producto_vencido')
  },
  {
    value: 'diferencia_precio',
    label: MOTIVOS_SALVEDAD_LABELS.diferencia_precio,
    descripcion: 'Desacuerdo con el precio del producto',
    devuelveStock: MOTIVOS_SALVEDAD_DEVUELVEN_STOCK.has('diferencia_precio')
  },
  {
    value: 'entregado_otro_cliente',
    label: MOTIVOS_SALVEDAD_LABELS.entregado_otro_cliente,
    descripcion: 'Se le entrego por error a otro cliente',
    devuelveStock: MOTIVOS_SALVEDAD_DEVUELVEN_STOCK.has('entregado_otro_cliente')
  },
  {
    value: 'otro',
    label: MOTIVOS_SALVEDAD_LABELS.otro,
    descripcion: 'Otro motivo (especificar en descripción)',
    devuelveStock: MOTIVOS_SALVEDAD_DEVUELVEN_STOCK.has('otro')
  }
]

export interface ModalSalvedadItemProps {
  pedidoId: string;
  item: PedidoItemDB;
  onSave: (data: {
    pedidoId: string;
    pedidoItemId: string;
    cantidadAfectada: number;
    motivo: MotivoSalvedad;
    descripcion?: string;
    fotoUrl?: string;
    devolverStock: boolean;
    clientRequestId?: string;
  }) => Promise<RegistrarSalvedadResult>;
  onClose: () => void;
}

export default function ModalSalvedadItem({
  pedidoId,
  item,
  onSave,
  onClose
}: ModalSalvedadItemProps): React.ReactElement {
  // Arranca vacía (03-7): con el total puesto, un Guardar apurado rechazaba la línea entera.
  const [cantidad, setCantidad] = useState<number | null>(null)
  // Cambia con cada botón (−, +, Todo) y rehace el campo: si estaba en rojo con el mismo número de
  // antes, el valor no cambia y el campo no se entera.
  const [vuelta, setVuelta] = useState(0)
  const ponerCantidad = (n: number): void => {
    setCantidad(n)
    setVuelta(v => v + 1)
  }
  const motivoCantidadRef = useRef<HTMLDivElement>(null)
  const campoCantidadRef = useRef<HTMLDivElement>(null)
  const [motivo, setMotivo] = useState<MotivoSalvedad | ''>('')
  const [descripcion, setDescripcion] = useState<string>('')
  const [guardando, setGuardando] = useState<boolean>(false)
  const [error, setError] = useState<string>('')
  // Idempotencia (mig 174): mientras la huella (pedido+item+cantidad+motivo) no
  // cambie, reintentar el mismo submit reusa el mismo UUID y el servidor lo
  // deduplica. Antes se acuñaba uno nuevo en cada intento y un reintento tras un
  // timeout aplicaba la salvedad dos veces: el total bajaba dos veces, el stock
  // volvía dos veces y, con la mig 167, el pago cobrado se recortaba dos veces.
  // #1435: la clave sobrevive a cerrar el modal y a una recarga (como la de los
  // cobros, #1410): si la primera había entrado, cerrar y volver a cargarla igual
  // no la registra de nuevo. Se olvida cuando entra.
  const { requestId, olvidar } = useRequestIdPersistente()
  // B20: los campos de número en rojo frenan el guardado.
  const ilegibles = useRegistroIlegibles()

  // En rojo no hay cantidad: el campo puede haber pasado por un pedazo legible («1» de «12»).
  const cantidadNum = ilegibles.hay ? 0 : cantidad ?? 0

  const productoNombre = item.producto?.nombre || 'Producto'
  const productoCodigo = item.producto?.codigo

  const handleSubmit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault()
    if (ilegibles.hay) return
    setError('')

    // Validaciones
    if (!motivo) {
      setError('Debe seleccionar un motivo')
      return
    }

    if (cantidadNum <= 0) {
      setError('La cantidad debe ser mayor a 0')
      return
    }

    if (cantidadNum > item.cantidad) {
      setError(`La cantidad no puede exceder ${item.cantidad} unidades`)
      return
    }

    if (motivo === 'otro' && descripcion.trim().length < 10) {
      setError('Para "Otro motivo" debe especificar una descripción de al menos 10 caracteres')
      return
    }

    const motivoSeleccionado = MOTIVOS_SALVEDAD.find(m => m.value === motivo)

    const huella = `salvedad|${pedidoId}|${item.id}|${cantidadNum}|${motivo}`
    setGuardando(true)
    try {
      const result = await onSave({
        pedidoId,
        pedidoItemId: item.id,
        cantidadAfectada: cantidadNum,
        motivo,
        descripcion: descripcion.trim() || undefined,
        devolverStock: motivoSeleccionado?.devuelveStock ?? true,
        clientRequestId: requestId(huella),
      })

      if (!result.success) {
        // #1508: la clave de una salvedad que un admin anuló ya no sirve (el
        // server contesta 'salvedad_anulada' y no la puede reusar). Se olvida,
        // así el próximo "Registrar" la carga como una nueva, con otra clave,
        // como dice el mensaje del server. Es lo que ya hacía el modal de
        // entrega (#1504).
        if (result.codigo === 'salvedad_anulada') olvidar([huella])
        setError(result.error || 'Error al registrar la salvedad')
        return
      }

      olvidar([huella])
      onClose()
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Error al registrar la salvedad'
      setError(errorMessage)
    } finally {
      setGuardando(false)
    }
  }

  const motivoSeleccionado = MOTIVOS_SALVEDAD.find(m => m.value === motivo)
  const montoAfectado = cantidadNum * item.precio_unitario
  const cantidadRestante = item.cantidad - cantidadNum

  // Dry-run: detecta si esta salvedad rompe alguna bonificacion de promo.
  const { data: promosAfectadas = [] } = useSimularSalvedadPromoImpactoQuery(
    pedidoId,
    item.id,
    cantidadNum > 0 && cantidadNum <= item.cantidad ? cantidadNum : 0,
  )
  const tienePromoRota = promosAfectadas.length > 0

  // #1192: la línea de un combo. Si el cliente la rechaza, el combo se rompe y
  // lo que se queda vuelve a su precio sin combo: el total puede SUBIR. El
  // chofer lo tiene que ver antes de confirmar, y antes de elegir el motivo
  // (le da al cliente la chance de quedarse el producto). Con un motivo nuestro
  // lo que se queda mantiene el precio de combo.
  const esCombo = esLineaDeCombo(item)
  const cantidadSimulada = cantidadNum > 0 && cantidadNum <= item.cantidad ? cantidadNum : 0
  const simularCombo = esCombo && cantidadSimulada > 0
  const {
    data: impactoSiRechaza = [],
    isError: errorSimulacionCombo,
  } = useSimularSalvedadesComboImpactoQuery(
    pedidoId,
    simularCombo ? [{ pedidoItemId: item.id, cantidadAfectada: cantidadSimulada, motivo: 'cliente_rechaza' }] : [],
    { enabled: simularCombo },
  )
  const motivoNuestro = Boolean(motivo) && !motivoRompeCombo(motivo)
  const { data: impactoMotivoNuestro = [] } = useSimularSalvedadesComboImpactoQuery(
    pedidoId,
    simularCombo && motivoNuestro ? [{ pedidoItemId: item.id, cantidadAfectada: cantidadSimulada, motivo }] : [],
    { enabled: simularCombo && motivoNuestro },
  )
  const recargoSiRechaza = recargoTotal(impactoSiRechaza)
  const cambioSiRechaza = cambioDelTotal(montoAfectado, recargoSiRechaza)
  const rompeCombo = esCombo && motivoRompeCombo(motivo) && recargoSiRechaza !== 0
  const comboSinCalculo = esCombo && motivoRompeCombo(motivo) && errorSimulacionCombo
  const ajusteMotivoNuestro = recargoTotal(impactoMotivoNuestro)

  // Con Guardar siempre a la vista, el detalle de lo que cambia la plata o el stock queda abajo sin
  // verse: el pie lo dice en una línea (03-7).
  const avisosDelPie = cantidadNum > 0 ? [
    rompeCombo && `Se rompe el combo: ${cambioSiRechaza > 0
      ? `el total sube ${formatPrecio(cambioSiRechaza)}`
      : `recargo de ${formatPrecio(recargoSiRechaza)}`}`,
    comboSinCalculo && 'No se pudo calcular el recargo del combo: el total puede subir',
    tienePromoRota && (promosAfectadas.some(p => p.sera_eliminada)
      ? 'Se pierde el regalo de una promoción'
      : 'Baja el regalo de una promoción'),
    motivoSeleccionado && !motivoSeleccionado.devuelveStock && 'No vuelve al stock: queda como merma',
  ].filter(Boolean) : []
  const faltaCantidad = Boolean(motivo) && cantidadNum <= 0 && !ilegibles.hay

  return (
<RegistroIlegiblesContext.Provider value={ilegibles.registro}>
    <EnCapa.Provider value>
      <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-lg max-h-[90dvh] flex flex-col overflow-hidden">
          {/* Header */}
          <div className="flex items-center justify-between p-4 border-b dark:border-gray-700 shrink-0">
            <div className="flex items-center gap-2">
              <div className="p-2 bg-amber-100 dark:bg-amber-900/30 rounded-lg">
                <AlertTriangle className="w-5 h-5 text-amber-600" />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-gray-800 dark:text-white">Reportar Salvedad</h2>
                <p className="text-sm text-gray-500">Item no entregado o con problema</p>
              </div>
            </div>
            <Button onClick={onClose} variant="ghost" size="iconSm" aria-label="Cerrar">
              <X className="w-5 h-5" />
            </Button>
          </div>

          {/* Se desplaza el medio; Guardar queda siempre a la vista (03-7) */}
          <form onSubmit={handleSubmit} className="flex flex-col min-h-0">
            <div className="overflow-y-auto min-h-0">
              {/* Info del producto */}
              <div className="p-4 bg-gray-50 dark:bg-gray-900 border-b dark:border-gray-700">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-white dark:bg-gray-800 rounded-lg border dark:border-gray-700">
                    <Package className="w-6 h-6 text-gray-400" />
                  </div>
                  <div className="flex-1">
                    <p className="font-medium text-gray-800 dark:text-white">{productoNombre}</p>
                    {productoCodigo && <p className="text-sm text-gray-500">Código: {productoCodigo}</p>}
                    <div className="flex gap-4 mt-1 text-sm">
                      <span>Cantidad pedida: <span className="font-bold text-blue-600">{item.cantidad}</span></span>
                      <span>Precio: <span className="font-bold">${item.precio_unitario.toLocaleString()}</span></span>
                    </div>
                    {esCombo && (
                      <p className="mt-1 text-xs text-purple-700 dark:text-purple-300 flex items-center gap-1" data-testid="info-linea-combo">
                        <Layers className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
                        {item.combo_id != null
                          ? 'Va en un combo: con un motivo nuestro mantiene el precio de combo; si lo rechaza el cliente, el combo se rompe.'
                          : 'Salió de un combo que rompió el cliente: va a su precio sin combo.'}
                      </p>
                    )}
                  </div>
                </div>
              </div>

              <div className="p-4 space-y-4">
                {/* Cantidad afectada — spinner touch-friendly */}
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                      Cantidad con problema *
                    </label>
                    <Button type="button" variant="secondary" size="touch" onClick={() => ponerCantidad(item.cantidad)}>
                      Todo ({item.cantidad})
                    </Button>
                  </div>
                  <div ref={campoCantidadRef} className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => ponerCantidad(cantidadNum - 1)}
                      disabled={cantidadNum <= 1}
                      className="h-14 w-14 shrink-0 flex items-center justify-center rounded-lg border-2 border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40 disabled:opacity-40 disabled:cursor-not-allowed active:scale-95 transition-all"
                      aria-label="Restar uno"
                    >
                      <Minus className="w-6 h-6" />
                    </button>
                    <NumberInput
                      key={vuelta}
                      aria-label="Cantidad con problema"
                      integer
                      min={1}
                      max={item.cantidad}
                      motivoMax={`La línea tiene ${item.cantidad}`}
                      motivoVacio="Poné una cantidad"
                      commitOnChange
                      value={cantidad}
                      onChange={setCantidad}
                      contenedorMotivo={() => motivoCantidadRef.current}
                      className="min-w-0 flex-1 h-14 text-center text-2xl font-bold border-2 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-amber-500 dark:bg-gray-700 dark:text-white"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => ponerCantidad(cantidadNum + 1)}
                      disabled={cantidadNum >= item.cantidad}
                      className="h-14 w-14 shrink-0 flex items-center justify-center rounded-lg border-2 border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40 disabled:opacity-40 disabled:cursor-not-allowed active:scale-95 transition-all"
                      aria-label="Sumar uno"
                    >
                      <Plus className="w-6 h-6" />
                    </button>
                  </div>
                  <div ref={motivoCantidadRef} />
                  <div className="mt-2 flex justify-between text-sm">
                    <span className="text-gray-600 dark:text-gray-400">
                      Se entregarán: <span className="font-bold text-green-600">{Math.max(0, cantidadRestante)}</span> unidades
                    </span>
                    <span className="text-gray-600 dark:text-gray-400">
                      Monto: <span className="font-bold text-red-600">${montoAfectado.toLocaleString()}</span>
                    </span>
                  </div>
                </div>

                {/* Motivo */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Motivo de la salvedad *
                  </label>
                  <div className="space-y-2">
                    {MOTIVOS_SALVEDAD.map(m => (
                      <button
                        key={m.value}
                        type="button"
                        onClick={() => setMotivo(m.value)}
                        className={`w-full flex items-start gap-3 p-3 border rounded-lg text-left transition-colors ${
                          motivo === m.value
                            ? 'border-amber-500 bg-amber-50 dark:bg-amber-900/20'
                            : 'border-gray-200 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700'
                        }`}
                      >
                        <div className={`w-4 h-4 rounded-full border-2 mt-0.5 flex-shrink-0 ${
                          motivo === m.value
                            ? 'border-amber-500 bg-amber-500'
                            : 'border-gray-300 dark:border-gray-500'
                        }`}>
                          {motivo === m.value && (
                            <div className="w-full h-full flex items-center justify-center">
                              <div className="w-1.5 h-1.5 bg-white rounded-full" />
                            </div>
                          )}
                        </div>
                        <div>
                          <p className={`font-medium ${motivo === m.value ? 'text-amber-700 dark:text-amber-400' : 'text-gray-700 dark:text-gray-300'}`}>
                            {m.label}
                          </p>
                          <p className="text-xs text-gray-500">{m.descripcion}</p>
                          {!m.devuelveStock && (
                            <p className="text-xs text-red-500 mt-1">No devuelve stock</p>
                          )}
                          {/* #1192: la consecuencia del rechazo, antes de elegirlo. */}
                          {motivoRompeCombo(m.value) && recargoSiRechaza !== 0 && (
                            <p className="text-xs font-semibold text-red-600 dark:text-red-400 mt-1" data-testid="aviso-combo-opcion">
                              Rompe el combo: {cambioSiRechaza > 0
                                ? `el total sube ${formatPrecio(cambioSiRechaza)}`
                                : `recargo de ${formatPrecio(recargoSiRechaza)}`}
                            </p>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Descripcion */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    <FileText className="w-4 h-4 inline mr-1" />
                    Descripción {motivo === 'otro' ? '*' : '(opcional)'}
                  </label>
                  <textarea
                    value={descripcion}
                    onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setDescripcion(e.target.value)}
                    placeholder="Detalle adicional sobre el problema..."
                    rows={3}
                    className="w-full px-4 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-amber-500 dark:bg-gray-700 dark:text-white"
                    required={motivo === 'otro'}
                  />
                </div>

                {/* Info de stock */}
                {motivoSeleccionado && (
                  <div className={`p-3 rounded-lg flex items-start gap-2 ${
                    motivoSeleccionado.devuelveStock
                      ? 'bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800'
                      : 'bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800'
                  }`}>
                    <AlertCircle className={`w-4 h-4 mt-0.5 flex-shrink-0 ${
                      motivoSeleccionado.devuelveStock ? 'text-green-600' : 'text-red-600'
                    }`} />
                    <div className="text-sm">
                      <p className={motivoSeleccionado.devuelveStock ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}>
                        {motivoSeleccionado.devuelveStock
                          ? 'El stock se devolvera al inventario'
                          : 'El stock NO se devolvera (se considera perdida)'
                        }
                      </p>
                      {/* #827: el faltante parcial. Estas unidades ya salieron del stock
                          al cargar el pedido y no existian: no vuelven, que es lo que
                          deja el contador bien. Si no hay de ningun producto, el camino
                          es cancelar con "Falta de stock", no una salvedad por renglon. */}
                      {motivo === 'faltante_stock' && (
                        <p className="mt-1 text-red-700 dark:text-red-400" data-testid="aviso-faltante-stock">
                          Estas unidades ya se descontaron al cargar el pedido y no existen: no vuelven al
                          stock y quedan registradas como merma (ajuste de inventario). Si no hay stock de
                          ningún producto del pedido, cancelalo con el motivo
                          &quot;Falta de stock&quot;.
                        </p>
                      )}
                      {/* #1015: la mercaderia existe, la tiene otro cliente. Vuelve al
                          stock (no es merma) y despues se recupera o se le cobra. */}
                      {motivo === 'entregado_otro_cliente' && (
                        <p className="mt-1 text-green-700 dark:text-green-400" data-testid="aviso-entregado-otro-cliente">
                          La mercadería existe, sólo que la tiene otro cliente: vuelve al stock y no es
                          merma. Si se recupera, ya está contada. Si se le cobra al otro cliente,
                          agregalo a su pedido.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {/* #1192: el combo roto por el cliente. Si romperlo sube el total,
                    sube: el chofer lo muestra antes de confirmar. */}
                {rompeCombo && (
                  <div
                    role="alert"
                    data-testid="aviso-combo-roto"
                    className="p-3 bg-red-50 dark:bg-red-900/20 border-2 border-red-400 dark:border-red-700 rounded-lg space-y-1.5"
                  >
                    <div className="flex items-start gap-2">
                      <Layers className="w-5 h-5 text-red-600 dark:text-red-400 flex-shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="flex-1 text-sm text-red-700 dark:text-red-300">
                        {combosRotos(impactoSiRechaza).map(c => (
                          <div key={c.combo_id}>
                            <p className="font-bold">
                              Se rompe {c.combos_antes - c.combos_despues === 1 ? 'un combo' : `${c.combos_antes - c.combos_despues} combos`}
                              {c.nombre ? ` "${c.nombre}"` : ''}
                            </p>
                            <ul className="mt-1 space-y-0.5">
                              {productosQueSalen(c).map(p => (
                                <li key={p.producto_id}>
                                  • {p.nombre || 'Producto'}: {p.unidades} {p.unidades === 1 ? 'vuelve' : 'vuelven'} a su precio sin combo
                                  {p.precio_sin_combo != null && ` (${formatPrecio(p.precio_sin_combo)})`}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                        <p className="mt-1">Recargo por combo roto: <span className="font-bold">{formatPrecio(recargoSiRechaza)}</span></p>
                        <p className="font-bold">
                          {cambioSiRechaza > 0
                            ? `El total del pedido sube ${formatPrecio(cambioSiRechaza)}`
                            : `El total del pedido baja ${formatPrecio(-cambioSiRechaza)}`}
                        </p>
                        <p className="text-xs">Si el cliente se queda con el producto, el combo no se rompe.</p>
                      </div>
                    </div>
                  </div>
                )}
                {comboSinCalculo && (
                  <div role="alert" data-testid="aviso-combo-sin-calculo" className="p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-300 dark:border-amber-700 rounded-lg">
                    <p className="text-sm text-amber-800 dark:text-amber-300">
                      No se pudo calcular el recargo del combo. Si el cliente rechaza el producto, el combo se rompe y el total puede subir.
                    </p>
                  </div>
                )}
                {esCombo && motivoNuestro && (
                  <div className="p-3 bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800 rounded-lg" data-testid="aviso-combo-se-mantiene">
                    <p className="text-sm text-purple-800 dark:text-purple-300">
                      Es un motivo nuestro: lo que se queda mantiene el precio de combo.
                      {ajusteMotivoNuestro !== 0 && (
                        <> Ajuste por combo: <span className="font-bold">{ajusteMotivoNuestro > 0 ? '+' : '-'}{formatPrecio(Math.abs(ajusteMotivoNuestro))}</span>.</>
                      )}
                    </p>
                  </div>
                )}

                {/* Alerta de promocion rota */}
                {tienePromoRota && (
                  <div
                    role="alert"
                    className="p-3 bg-red-50 dark:bg-red-900/20 border-2 border-red-400 dark:border-red-700 rounded-lg space-y-2"
                  >
                    <div className="flex items-start gap-2">
                      <Gift className="w-5 h-5 text-red-600 dark:text-red-400 flex-shrink-0 mt-0.5" />
                      <div className="flex-1">
                        <p className="text-sm font-bold text-red-700 dark:text-red-300">
                          Atención: esta salvedad afecta {promosAfectadas.length === 1 ? 'una promoción' : 'varias promociones'}
                        </p>
                        <ul className="mt-1.5 space-y-1">
                          {promosAfectadas.map(p => (
                            <li key={p.promocion_id} className="text-sm text-red-700 dark:text-red-300">
                              •{' '}
                              <span className="font-semibold">{p.promo_nombre}:</span>{' '}
                              {p.sera_eliminada ? (
                                <>
                                  se cancela por completo el regalo{' '}
                                  <span className="italic">
                                    &ldquo;{p.descripcion_regalo || `${p.bonif_actual} unidades`}&rdquo;
                                  </span>
                                </>
                              ) : (
                                <>
                                  el regalo baja de <span className="font-bold">{p.bonif_actual}</span> a{' '}
                                  <span className="font-bold">{p.bonif_esperada}</span> unidades
                                  {p.descripcion_regalo && ` (${p.descripcion_regalo})`}
                                </>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="shrink-0 p-4 border-t dark:border-gray-700 space-y-2">
              {/* Error */}
              {error && (
                <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                  <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
                </div>
              )}

              {/* Botones touch-friendly */}
              {/* N4/T2: dice por qué está frenado el Guardar y lleva al campo en rojo. */}
              <AvisoCamposEnRojo />
              {avisosDelPie.length > 0 && (
                <p data-testid="avisos-pie" className="text-sm font-medium text-red-700 dark:text-red-300">
                  {avisosDelPie.join(' · ')}
                </p>
              )}
              {faltaCantidad && (
                <button
                  type="button"
                  onClick={() => campoCantidadRef.current?.querySelector('input')?.focus()}
                  className="block w-full py-1 text-left text-sm font-medium text-amber-800 dark:text-amber-300 underline"
                >
                  Falta la cantidad (o tocá «Todo»)
                </button>
              )}
              <div className="flex gap-3">
                {/* size="touch" (48px) no llega a los 56px del submit de al lado:
                    min-h-[56px] en el className gana y empareja el footer. */}
                <Button
                  type="button"
                  variant="secondary"
                  size="touch"
                  onClick={onClose}
                  className="flex-1 min-h-[56px] border-2"
                >
                  Cancelar
                </Button>
                {/* Cambia de color en runtime: ámbar por defecto, rojo si la salvedad
                    rompe una promo (tienePromoRota) o un combo (rompeCombo, #1192).
                    El ámbar se deja crudo (tabla de mapeo); se deja fuera de Button a
                    propósito por el mismo swap condicional que en ModalPagoPedido. */}
                <button
                  type="submit"
                  disabled={guardando || !motivo || cantidadNum <= 0 || ilegibles.hay}
                  className={`flex-1 min-h-[56px] px-4 py-3 text-white rounded-lg transition-colors flex items-center justify-center gap-2 font-semibold active:scale-95 ${
                    tienePromoRota || rompeCombo
                      ? 'bg-red-600 hover:bg-red-700 disabled:bg-red-400'
                      : 'bg-amber-600 hover:bg-amber-700 disabled:bg-amber-400'
                  }`}
                >
                  {guardando ? (
                    <>
                      <span className="animate-spin">...</span>
                      Registrando...
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-5 h-5" />
                      {rompeCombo
                        ? 'Confirmar (se rompe el combo)'
                        : tienePromoRota ? 'Confirmar (se pierde promo)' : 'Registrar Salvedad'}
                    </>
                  )}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </EnCapa.Provider>
    </RegistroIlegiblesContext.Provider>
  )
}

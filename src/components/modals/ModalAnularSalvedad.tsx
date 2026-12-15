/**
 * Modal de ANULACION de una salvedad (mig 244, decision #621).
 *
 * Anular no es resolver. Las seis resoluciones de ModalResolverSalvedad sólo
 * dicen quien se hace cargo del monto; esto deshace la salvedad entera:
 *
 *   · la linea recupera lo que ESTA salvedad le saco (#1140: suma
 *     cantidad_afectada, no vuelve a cantidad_original, que con otra salvedad
 *     viva sobre la misma linea la subia de mas) y el pedido recalcula su
 *     total, y el cobro que la salvedad habia recortado de la boleta se repone
 *     (mig 497, COB-1; con tope en lo que la boleta debe), asi que el cliente NO
 *     vuelve a pagar lo que ya habia pagado;
 *   · si la salvedad habia devuelto stock, se vuelve a descontar;
 *   · si era por dañado, vencido o faltante de stock, la merma que dejo queda
 *     anulada.
 *
 * Por eso la confirmacion es explicita y esta ACA ADENTRO, no como un segundo
 * modal hermano: el aviso de lo que se mueve y el boton que lo mueve tienen que
 * verse juntos.
 *
 * El schema Zod va CO-LOCADO en este archivo, no importado de `lib/schemas`
 * (CLAUDE.md): esta vista es lazy, y un bundle viejo del PWA validando contra
 * un schema desincronizado tira "Invalid input" sin ningun error de chunk.
 */
import React, { useState, FormEvent, ChangeEvent } from 'react'
import { X, AlertTriangle, FileText, Undo2 } from 'lucide-react'
import { z } from 'zod'
import { Button } from '../ui/Button'
import { MOTIVOS_SALVEDAD_LABELS } from '../../lib/schemas'
import { formatPrecio } from '../../utils/formatters'
import type { DestinoCobroSalvedad, SalvedadItemDBExtended } from '../../types'
import { EnCapa } from '../ui/vidrio'

/** Las notas son obligatorias: mueve stock y plata, tiene que quedar el por que. */
// eslint-disable-next-line react-refresh/only-export-components
export const anularSalvedadSchema = z.object({
  notas: z.string().trim().min(5, 'Escribí por qué se anula (mínimo 5 caracteres)')
})

export type AnularSalvedadFormData = z.infer<typeof anularSalvedadSchema>

/** Los motivos que dejan una fila en `mermas_stock` (mig 234; el faltante,
 *  mig 297 / #847). Espejo del guard de `anular_salvedad`. */
const MOTIVOS_CON_MERMA = ['producto_danado', 'producto_vencido', 'faltante_stock'] as const

export interface ModalAnularSalvedadProps {
  salvedad: SalvedadItemDBExtended;
  /**
   * Anula. Si el server avisa que parte del cobro recortado no se pudo reponer
   * (`cobroSinReponer`, COB-A #1595), el modal lo muestra y no se cierra solo.
   */
  onAnular: (notas: string, destinoCobro?: DestinoCobroSalvedad) => Promise<{ cobroSinReponer?: number } | void>;
  /**
   * #1760: anula sólo la marca (`anular_salvedad_solo_marca`, sólo admin) cuando una edición posterior
   * del pedido ya corrigió cantidades, stock y plata. Sin esta prop, el modal muestra el rechazo del
   * server como cualquier otro error.
   */
  onAnularSoloMarca?: (motivo: string) => Promise<void>;
  onClose: () => void;
}

export default function ModalAnularSalvedad({
  salvedad,
  onAnular,
  onAnularSoloMarca,
  onClose
}: ModalAnularSalvedadProps): React.ReactElement {
  const [notas, setNotas] = useState<string>('')
  const [guardando, setGuardando] = useState<boolean>(false)
  const [error, setError] = useState<string>('')
  // COB-A: la salvedad ya se anuló, pero parte del cobro que había recortado no volvió a la boleta.
  const [cobroSinReponer, setCobroSinReponer] = useState<number>(0)
  // T5 (decisión del dueño 28/11): la caja de ese día está cerrada; el admin elige a dónde va la
  // diferencia que recortó la salvedad. Se pide cuando el server lo avisa.
  const [pideDestino, setPideDestino] = useState<boolean>(false)
  const [destino, setDestino] = useState<DestinoCobroSalvedad | null>(null)
  // #1760: el pedido se editó después de la salvedad; sólo se puede anular la marca.
  const [soloMarca, setSoloMarca] = useState<boolean>(false)

  // El faltante sobre un regalo no movio stock, asi que no dejo merma (#847).
  const dejoMerma = (MOTIVOS_CON_MERMA as readonly string[]).includes(salvedad.motivo)
    && !(salvedad.motivo === 'faltante_stock' && salvedad.es_bonificacion === true)

  const handleSubmit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault()
    setError('')

    const parsed = anularSalvedadSchema.safeParse({ notas })
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Datos inválidos')
      return
    }

    if (soloMarca && onAnularSoloMarca) {
      setGuardando(true)
      try {
        await onAnularSoloMarca(parsed.data.notas)
        onClose()
      } catch (err) {
        setError(err instanceof Error ? err.message : 'No se pudo anular la marca de la salvedad')
      } finally {
        setGuardando(false)
      }
      return
    }

    if (pideDestino && !destino) {
      setError('Elegí a dónde va la diferencia: a la caja de quien cobró o como deuda del cliente')
      return
    }

    setGuardando(true)
    try {
      const resultado = await onAnular(parsed.data.notas, pideDestino && destino ? destino : undefined)
      const sinReponer = resultado?.cobroSinReponer ?? 0
      if (sinReponer > 0) {
        // Ya está anulada: no se cierra hasta que se vea el aviso, y no se vuelve a anular.
        setCobroSinReponer(sinReponer)
        return
      }
      onClose()
    } catch (err) {
      if (err instanceof Error && (err as { pideDestino?: boolean }).pideDestino) setPideDestino(true)
      if (onAnularSoloMarca && err instanceof Error && (err as { pedidoEditado?: boolean }).pedidoEditado) {
        setSoloMarca(true)
        setError('')
        return
      }
      setError(err instanceof Error ? err.message : 'No se pudo anular la salvedad')
    } finally {
      setGuardando(false)
    }
  }

  return (
    <EnCapa.Provider value>
      <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
          {/* Header */}
          <div className="flex items-center justify-between p-4 border-b dark:border-gray-700">
            <div className="flex items-center gap-2">
              <div className="p-2 bg-red-100 dark:bg-red-900/30 rounded-lg">
                <Undo2 className="w-5 h-5 text-red-600" />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-gray-800 dark:text-white">Anular salvedad</h2>
                <p className="text-sm text-gray-500">ID: {salvedad.id}</p>
              </div>
            </div>
            <Button variant="ghost" size="iconSm" onClick={onClose} aria-label="Cerrar">
              <X className="w-5 h-5" />
            </Button>
          </div>

          <form onSubmit={handleSubmit} className="p-4 space-y-4">
            {/* Que se esta anulando */}
            <div className="p-3 bg-gray-50 dark:bg-gray-900 rounded-lg text-sm space-y-1">
              <p className="font-medium text-gray-800 dark:text-white">
                {salvedad.producto_nombre || salvedad.producto?.nombre || 'Producto'}
              </p>
              <p className="text-gray-600 dark:text-gray-400">
                {MOTIVOS_SALVEDAD_LABELS[salvedad.motivo]} · {salvedad.cantidad_afectada} u. ·{' '}
                {formatPrecio(salvedad.monto_afectado)}
              </p>
              <p className="text-gray-600 dark:text-gray-400">
                Cliente: {salvedad.cliente_nombre || '-'}
              </p>
            </div>

            {soloMarca && (
              <div role="status" className="p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg text-sm text-amber-800 dark:text-amber-300 space-y-2">
                <p className="font-medium">El pedido se editó después de esta salvedad</p>
                <p>
                  La edición ya corrigió las cantidades, el stock y la plata. Anular de la forma común las
                  sumaría otra vez. Podés anular sólo la marca: la salvedad queda anulada sin mover la línea,
                  el total ni los cobros.
                </p>
                {/* Decisión del dueño del 07/12 (#1760): la merma y la rotura se anulan con la marca. */}
                {dejoMerma && (
                  <p>
                    La merma de {salvedad.cantidad_afectada} u. que dejó se anula y esas unidades vuelven al
                    stock. Si la rotura se le cargó a un empleado, se le compensa.
                  </p>
                )}
              </div>
            )}

            {/* La confirmacion: que mueve, en concreto */}
            {!soloMarca && (
            <div className="p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
                <div className="text-sm text-amber-800 dark:text-amber-300 space-y-2">
                  <p className="font-medium">Anular mueve stock y plata. Se va a:</p>
                  <ul className="list-disc pl-4 space-y-1">
                    <li>
                      {/* #1140: anular suma lo suyo. Sin linea (la salvedad la dejo en 0 y
                          se borro: pedido_item_id queda NULL por el ON DELETE SET NULL,
                          aunque el tipo diga string), #1161: el server se lo suma a la
                          linea del pedido con el mismo producto y precio (la que reinserto
                          otra anulacion), o agrega una nueva si no hay. Desde aca no se
                          sabe cual de las dos: la frase cubre las dos. */}
                      {salvedad.pedido_item_id
                        ? `sumarle ${salvedad.cantidad_afectada} u. a la línea`
                        : `devolver ${salvedad.cantidad_afectada} u. al pedido (a la línea del producto si sigue con el mismo precio, o en una línea nueva)`}{' '}
                      y recalcular el total del pedido: el pedido recupera{' '}
                      {formatPrecio(salvedad.monto_afectado)}
                    </li>
                    {/* COB-A / mig 497: lo que la salvedad había bajado de un cobro de la
                        boleta se repone; el cliente no tiene que pagarlo otra vez. */}
                    <li>
                      si al registrarla había bajado un cobro de la boleta, reponer ese cobro (hasta
                      lo que la boleta debe): lo que el cliente ya pagó no se le vuelve a cobrar
                    </li>
                    {salvedad.stock_devuelto && (
                      <li>
                        volver a descontar {salvedad.cantidad_afectada} u. de stock, que la salvedad
                        había devuelto
                      </li>
                    )}
                    {dejoMerma && (
                      <li>
                        anular la merma de {salvedad.cantidad_afectada} u. que dejó esta salvedad:
                        deja de contar como pérdida en los reportes
                      </li>
                    )}
                  </ul>
                  <p>No se puede deshacer.</p>
                </div>
              </div>
            </div>
            )}

            {/* Notas */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                <FileText className="w-4 h-4 inline mr-1" />
                Por qué se anula *
              </label>
              <textarea
                value={notas}
                onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setNotas(e.target.value)}
                placeholder="Ej: se cargó por error, la mercadería llegó bien"
                rows={3}
                className="w-full px-4 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-red-500 dark:bg-gray-700 dark:text-white"
                required
              />
            </div>

            {pideDestino && (
              <fieldset className="p-3 border border-amber-300 dark:border-amber-700 rounded-lg space-y-2 text-sm">
                <legend className="px-1 font-medium text-gray-800 dark:text-white">
                  Una caja de esta boleta está cerrada: ¿a dónde va la diferencia?
                </legend>
                <label className="flex items-start gap-2">
                  <input type="radio" name="destino-cobro" checked={destino === 'cobrador'} onChange={() => setDestino('cobrador')} />
                  <span>A la caja de quien cobró: vuelve como un cobro nuevo en su próximo día abierto (hoy, o mañana si hoy ya está cerrada), y la tiene que entregar.</span>
                </label>
                <label className="flex items-start gap-2">
                  <input type="radio" name="destino-cobro" checked={destino === 'cliente'} onChange={() => setDestino('cliente')} />
                  <span>Al cliente: no se repone el cobro y la boleta queda debiendo la diferencia. Lo que se recortó de una caja abierta se repone igual.</span>
                </label>
              </fieldset>
            )}

            {error && (
              <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
              </div>
            )}

            {cobroSinReponer > 0 && (
              <div role="alert" className="p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-300 dark:border-amber-700 rounded-lg text-sm text-amber-900 dark:text-amber-200 space-y-1">
                <p className="font-medium">La salvedad quedó anulada, pero parte del cobro no se pudo reponer.</p>
                <p>
                  {formatPrecio(cobroSinReponer)} del cobro que la salvedad había bajado no volvió a la
                  boleta: el cobro ya no está, o la boleta ya no debe esa plata. Revisá los pagos del pedido.
                </p>
              </div>
            )}

            <div className="flex gap-3 pt-2">
              {cobroSinReponer > 0 ? (
                <Button type="button" variant="secondary" size="md" onClick={onClose} className="flex-1">
                  Entendido
                </Button>
              ) : (
                <>
                  <Button type="button" variant="secondary" size="md" onClick={onClose} className="flex-1">
                    Cancelar
                  </Button>
                  <Button
                    type="submit"
                    variant="danger"
                    size="md"
                    disabled={guardando || notas.trim().length < 5}
                    className="flex-1"
                  >
                    <Undo2 className="w-4 h-4" />
                    {guardando ? 'Anulando...' : soloMarca ? 'Anular sólo la marca' : 'Anular salvedad'}
                  </Button>
                </>
              )}
            </div>
          </form>
        </div>
      </div>
    </EnCapa.Provider>
  )
}

/**
 * ModalCobroReparto — el cobro de una parada del reparto (#1699).
 *
 * Lo que el chofer necesita en la puerta del cliente, en una pantalla:
 *  - el saldo del cliente: lo que debe y lo que tiene a favor;
 *  - sus boletas abiertas, también las anteriores y las de otro reparto, para cobrarlas en la misma
 *    entrega (la «contraboleta»: paga la boleta anterior y la de hoy queda para la próxima);
 *  - cobrar de más: lo que sobra queda a favor del cliente (y paga sus otras boletas, si debe);
 *  - el redondeo: una diferencia de hasta el margen de la sucursal entre lo que paga en efectivo y lo
 *    que debe no deja saldo (debe $ 3.571, paga $ 3.580: rinde $ 3.580 y no le queda nada a favor).
 *
 * Antes de cobrar dice qué va a pasar (`planCobroReparto`, el espejo de la regla del server). El
 * cobro es UNA llamada a `cobrar_en_reparto`, con una clave que sobrevive a cerrar el modal: si la
 * respuesta se pierde, el reintento no cobra dos veces (#1410).
 *
 * Decisiones del dueño del 02/12: el redondeo se aplica solo, siempre que entre en el margen (P7, sin
 * casilla); sólo se ofrecen las boletas entregadas y las que se llevan hoy (PA); y si la boleta de esta
 * entrega queda debiendo, se pide confirmar que queda en cuenta corriente (P6).
 */
import { useMemo, useState } from 'react'
import { Loader2, Plus, Trash2, AlertCircle, RefreshCw } from 'lucide-react'
import ModalBase from './ModalBase'
import { Button } from '../ui/Button'
import NumberInput from '../ui/NumberInput'
import MontoLeido from '../ui/MontoLeido'
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo'
import { RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles'
import { useClavesDeRenglones } from '../../hooks/useClavesDeRenglones'
import { useRequestIdPersistente } from '../../hooks/useRequestIdPersistente'
import { FORMAS_PAGO_SELECCIONABLES } from '../../constants/formasPago'
import { formatPrecio, formatFecha, fechaLocalISO } from '../../utils/formatters'
import { planCobroReparto } from '../../utils/cobroReparto'
import {
  useCobroRepartoClienteQuery,
  useCobrarEnRepartoMutation,
  type CobrarEnRepartoResult,
} from '../../hooks/queries/useCobroRepartoQuery'

interface LineaCobro {
  formaPago: string
  monto: number
}

export interface ModalCobroRepartoProps {
  clienteId: string
  clienteNombre: string
  /** La boleta de esta parada: arranca elegida. */
  pedidoId: string
  /** Lo que le falta a la boleta de esta parada (la lectura viva del recorrido). */
  faltaPedido: number
  onClose: () => void
  /** El cobro entró: lo que canceló la boleta de esta parada, para marcarla entregada. */
  onCobrado: (resultado: CobrarEnRepartoResult) => void
  /** Entregar sin cobrar (a cuenta corriente). */
  onEntregarSinCobrar?: () => Promise<void>
}

const FORMAS = FORMAS_PAGO_SELECCIONABLES.filter(f => !f.noDineraria)

/**
 * M4 (revisión de #1699): a lo sumo una transferencia por cobro, como pide el server. La 566 junta en
 * una sola transferencia a verificar los pagos por transferencia de un mismo cobro: dos se mezclarían.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function formasDeLaLinea(lineas: ReadonlyArray<{ formaPago: string }>, i: number): typeof FORMAS {
  const otraTransferencia = lineas.some((l, j) => j !== i && l.formaPago === 'transferencia')
  return otraTransferencia ? FORMAS.filter(f => f.value !== 'transferencia') : FORMAS
}

export default function ModalCobroReparto({
  clienteId,
  clienteNombre,
  pedidoId,
  faltaPedido,
  onClose,
  onCobrado,
  onEntregarSinCobrar,
}: ModalCobroRepartoProps) {
  const ilegibles = useRegistroIlegibles()
  const saldo = useCobroRepartoClienteQuery(clienteId)
  const cobrar = useCobrarEnRepartoMutation()
  const { requestId, olvidar } = useRequestIdPersistente()

  const [elegidas, setElegidas] = useState<ReadonlySet<string>>(new Set([String(pedidoId)]))
  const [lineas, setLineas] = useState<LineaCobro[]>([{ formaPago: 'efectivo', monto: Math.max(faltaPedido, 0) }])
  const claves = useClavesDeRenglones(lineas.length)
  const [error, setError] = useState('')
  // P6: la boleta de esta entrega queda debiendo y el chofer tiene que confirmarlo.
  const [confirmandoCtaCte, setConfirmandoCtaCte] = useState(false)
  const [entregando, setEntregando] = useState(false)

  const boletas = saldo.data?.boletas ?? []
  const margen = saldo.data?.margenRedondeo ?? 0
  // Las elegidas en el orden del server (la más vieja primero). La de esta parada puede no venir si
  // ya está paga (otro cobro): entonces no se cobra.
  const boletasElegidas = boletas.filter(b => elegidas.has(b.id))
  const boletasOtras = boletas.filter(b => !elegidas.has(b.id))
  const debeElegidas = boletasElegidas.reduce((s, b) => s + b.falta, 0)
  const aFavorUsable = saldo.data?.aFavorUsable ?? 0
  const plan = useMemo(
    () => planCobroReparto(
      boletasElegidas.map(b => ({ id: b.id, falta: b.falta })),
      boletasOtras.map(b => ({ id: b.id, falta: b.falta })),
      lineas, margen, aFavorUsable),
    [boletasElegidas, boletasOtras, lineas, margen, aFavorUsable],
  )
  // P6 (con B5): lo que le queda a la boleta de esta entrega después del cobro, también si lo de más la pagó.
  const boletaDeHoy = boletas.find(b => b.id === String(pedidoId))
  const quedaDeHoy = boletaDeHoy ? (plan.quedaPorBoleta[boletaDeHoy.id] ?? boletaDeHoy.falta) : 0
  const efectivo = lineas.filter(l => l.formaPago === 'efectivo').reduce((s, l) => s + (l.monto || 0), 0)

  const huella = [
    clienteId,
    [...elegidas].sort().join(','),
    lineas.map(l => `${l.formaPago}:${l.monto.toFixed(2)}`).join(';'),
  ].join('|')

  const guardando = cobrar.isPending || entregando
  const transferencias = lineas.filter(l => l.formaPago === 'transferencia').length
  const puedeCobrar = !guardando && !ilegibles.hay && boletasElegidas.length > 0 && plan.cobrado > 0 && saldo.isSuccess
    && transferencias <= 1

  const alternar = (id: string): void => {
    setElegidas(prev => {
      const sig = new Set(prev)
      if (sig.has(id)) sig.delete(id)
      else sig.add(id)
      return sig
    })
  }

  const cambiarLinea = (i: number, cambio: Partial<LineaCobro>): void => {
    setLineas(prev => prev.map((l, j) => (j === i ? { ...l, ...cambio } : l)))
  }

  const confirmar = async (): Promise<void> => {
    if (!puedeCobrar) return
    if (quedaDeHoy > 0.01 && !confirmandoCtaCte) {
      setConfirmandoCtaCte(true)
      return
    }
    setConfirmandoCtaCte(false)
    setError('')
    try {
      const resultado = await cobrar.mutateAsync({
        clienteId,
        pedidoIds: boletasElegidas.map(b => b.id),
        pagos: lineas.filter(l => l.monto > 0),
        fecha: fechaLocalISO(),
        clientRequestId: requestId(huella),
      })
      olvidar([huella])
      onCobrado(resultado)
    } catch (e) {
      setError((e as Error).message || 'No se pudo registrar el cobro')
    }
  }

  const entregarSinCobrar = async (): Promise<void> => {
    if (!onEntregarSinCobrar) return
    setEntregando(true)
    setError('')
    try {
      await onEntregarSinCobrar()
    } catch (e) {
      setError((e as Error).message || 'No se pudo confirmar la entrega')
    } finally {
      setEntregando(false)
    }
  }

  return (
    <RegistroIlegiblesContext.Provider value={ilegibles.registro}>
      <ModalBase
        title={`Cobrar — ${clienteNombre}`}
        description="Cobrar la boleta de esta entrega y, si el cliente paga más, sus boletas anteriores."
        onClose={onClose}
        maxWidth="max-w-lg"
      >
        <div className="space-y-4 p-4">
          {/* El saldo del cliente */}
          {saldo.isLoading && (
            <p className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Leyendo el saldo del cliente…</p>
          )}
          {saldo.isError && (
            <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300">
              <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <div className="flex-1">
                <p>{(saldo.error as Error)?.message || 'No se pudo leer el saldo del cliente.'}</p>
                <button type="button" onClick={() => { void saldo.refetch() }} className="mt-1 inline-flex items-center gap-1 font-medium underline">
                  <RefreshCw className="h-3 w-3" /> Reintentar
                </button>
              </div>
            </div>
          )}
          {saldo.isSuccess && (
            <>
              <div className="grid grid-cols-2 gap-2 text-sm" data-testid="saldo-cliente-reparto">
                <div className="rounded-lg bg-amber-50 p-2 dark:bg-amber-900/20">
                  <p className="text-xs text-gray-500 dark:text-gray-400">Debe</p>
                  <p className="text-base font-semibold text-gray-900 dark:text-white">{formatPrecio(saldo.data.debe)}</p>
                </div>
                <div className="rounded-lg bg-emerald-50 p-2 dark:bg-emerald-900/20">
                  <p className="text-xs text-gray-500 dark:text-gray-400">A favor</p>
                  <p className="text-base font-semibold text-gray-900 dark:text-white">{formatPrecio(saldo.data.aFavor)}</p>
                </div>
              </div>
              {saldo.data.debeNoCobrable > 0 && (
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {formatPrecio(saldo.data.debeNoCobrable)} son de boletas que todavía no salieron: no se cobran acá.
                </p>
              )}

              <fieldset>
                <legend className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">Boletas que cobra</legend>
                {boletas.length === 0 && (
                  <p className="text-sm text-gray-500">El cliente no debe ninguna boleta.</p>
                )}
                <ul className="space-y-1">
                  {boletas.map(b => (
                    <li key={b.id}>
                      <label className="flex items-center gap-2 rounded-lg border px-2 py-2 text-sm dark:border-gray-600">
                        <input
                          type="checkbox"
                          checked={elegidas.has(b.id)}
                          onChange={() => { alternar(b.id); setConfirmandoCtaCte(false) }}
                          className="h-4 w-4"
                        />
                        <span className="flex-1 dark:text-gray-200">
                          #{b.id} · {formatFecha(b.fecha)}
                          {b.id === String(pedidoId) ? ' · esta entrega' : b.delQueCobra ? '' : ' · anterior'}
                        </span>
                        <span className="font-semibold dark:text-white">{formatPrecio(b.falta)}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
            </>
          )}

          {/* Lo que paga */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-gray-700 dark:text-gray-300">Lo que paga</p>
              {boletasElegidas.length > 0 && (
                <button
                  type="button"
                  className="text-xs font-medium text-blue-600 underline dark:text-blue-400"
                  onClick={() => setLineas([{ formaPago: 'efectivo', monto: debeElegidas }])}
                >
                  Lo que debe ({formatPrecio(debeElegidas)})
                </button>
              )}
            </div>
            {lineas.map((l, i) => (
              <div key={claves.de(i)} className="flex items-start gap-2">
                <select
                  value={l.formaPago}
                  onChange={e => cambiarLinea(i, { formaPago: e.target.value })}
                  aria-label="Forma de pago"
                  className="flex-1 rounded-lg border px-2 py-2 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                >
                  {formasDeLaLinea(lineas, i).map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
                </select>
                <div className="flex-1">
                  <NumberInput
                    min={0}
                    emptyValue={0}
                    commitOnChange
                    value={l.monto}
                    onChange={n => { cambiarLinea(i, { monto: n }); setConfirmandoCtaCte(false) }}
                    aria-label="Monto"
                    className="w-full rounded-lg border px-2 py-2 text-sm font-semibold dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                  />
                  <MontoLeido monto={l.monto} />
                </div>
                {lineas.length > 1 && (
                  <button
                    type="button"
                    onClick={() => { setLineas(prev => prev.filter((_, j) => j !== i)); claves.quitar(i) }}
                    className="rounded p-2 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20"
                    aria-label="Quitar forma de pago"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            ))}
            {lineas.length < 4 && (
              <button
                type="button"
                onClick={() => {
                  setLineas(prev => [...prev, {
                    formaPago: prev.some(l => l.formaPago === 'transferencia') ? 'cheque' : 'transferencia',
                    monto: 0,
                  }])
                  claves.agregar()
                }}
                className="inline-flex items-center gap-1 text-sm text-blue-600 dark:text-blue-400"
              >
                <Plus className="h-4 w-4" /> Otra forma de pago
              </button>
            )}
          </div>

          {margen > 0 && (
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Una diferencia en efectivo de hasta {formatPrecio(margen)} no deja saldo (redondeo).
            </p>
          )}

          {/* Qué va a pasar */}
          {saldo.isSuccess && boletasElegidas.length > 0 && plan.cobrado > 0 && (
            <div className="space-y-1 rounded-lg bg-gray-50 p-3 text-sm dark:bg-gray-800 dark:text-gray-200" role="status" data-testid="plan-cobro-reparto">
              {plan.redondeo > 0 && <p>No queda saldo: {formatPrecio(plan.redondeo)} de más por redondeo.</p>}
              {plan.redondeo < 0 && <p>No queda saldo: se redondean {formatPrecio(-plan.redondeo)} a favor del cliente.</p>}
              {plan.creditoUsado > 0 && <p>Se usan {formatPrecio(plan.creditoUsado)} del saldo a favor del cliente.</p>}
              {boletasOtras.some(b => (plan.quedaPorBoleta[b.id] ?? b.falta) < b.falta - 0.005) && (
                <p>Lo de más paga otras boletas del cliente, de la más vieja a la más nueva.</p>
              )}
              {plan.aFavor > 0 && <p>Quedan {formatPrecio(plan.aFavor)} a favor del cliente.</p>}
              {plan.quedaDebiendo > 0 && <p>Queda debiendo {formatPrecio(plan.quedaDebiendo)}.</p>}
              {plan.redondeoSinEfectivo && <p>El redondeo es sólo del efectivo.</p>}
              {plan.redondeo === 0 && plan.aFavor === 0 && plan.quedaDebiendo === 0 && <p>Quedan pagas las boletas elegidas.</p>}
              {efectivo > 0 && <p className="font-medium">En efectivo rendís {formatPrecio(efectivo)}.</p>}
            </div>
          )}

          {confirmandoCtaCte && boletaDeHoy && (
            <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200" data-testid="aviso-cuenta-corriente">
              La boleta de hoy (#{boletaDeHoy.id}, {formatPrecio(quedaDeHoy)}) queda en cuenta corriente. ¿Confirmás el cobro igual?
            </div>
          )}

          {error && (
            <p role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300">
              <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" /> {error}
            </p>
          )}
        </div>

        <AvisoCamposEnRojo className="mx-4 mb-2" />
        <div className="flex flex-wrap justify-end gap-2 border-t bg-gray-50 p-4 dark:bg-gray-800">
          <Button variant="ghost" size="md" onClick={onClose} disabled={guardando}>Cancelar</Button>
          {onEntregarSinCobrar && (
            <Button variant="secondary" size="md" onClick={() => { void entregarSinCobrar() }} disabled={guardando}>
              Entregar sin cobrar
            </Button>
          )}
          <Button variant="primary" size="md" onClick={() => { void confirmar() }} disabled={!puedeCobrar}>
            {cobrar.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {confirmandoCtaCte ? 'Confirmar y cobrar' : 'Cobrar'} {formatPrecio(plan.cobrado)}
          </Button>
        </div>
      </ModalBase>
    </RegistroIlegiblesContext.Provider>
  )
}

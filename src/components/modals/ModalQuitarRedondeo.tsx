/**
 * «Quitar redondeo» de un cobro (#1699, PE: decisión del dueño del 02/12). Desde la ficha del cliente,
 * sólo admin y encargado, con motivo. Dice antes qué pasa:
 *  - redondeo de menos (−$ 21): la boleta vuelve a deber los $ 21;
 *  - redondeo de más (+$ 9, el cliente pide el vuelto): la boleta sigue saldada y los $ 9 quedan a favor
 *    del cliente (pagan sus otras boletas abiertas, si tiene).
 * La caja de quien cobró no se mueve: la plata que entró es la misma.
 */
import { useState } from 'react'
import { AlertCircle, Loader2 } from 'lucide-react'
import ModalBase from './ModalBase'
import { Button } from '../ui/Button'
import { formatPrecio } from '../../utils/formatters'
import { useQuitarRedondeoMutation } from '../../hooks/queries/useCobroRepartoQuery'

export interface ModalQuitarRedondeoProps {
  pagoId: string
  pedidoId: string | null
  /** pagos.redondeo: + de más, − de menos. */
  redondeo: number
  onClose: () => void
  onHecho: () => void
}

export default function ModalQuitarRedondeo({ pagoId, pedidoId, redondeo, onClose, onHecho }: ModalQuitarRedondeoProps) {
  const quitar = useQuitarRedondeoMutation()
  const [motivo, setMotivo] = useState('')
  const [error, setError] = useState('')
  const motivoOk = motivo.trim().length >= 3
  const monto = formatPrecio(Math.abs(redondeo))

  const confirmar = async (): Promise<void> => {
    if (!motivoOk || quitar.isPending) return
    setError('')
    try {
      await quitar.mutateAsync({ pagoId, motivo: motivo.trim() })
      onHecho()
      onClose()
    } catch (e) {
      setError((e as Error).message || 'No se pudo quitar el redondeo')
    }
  }

  return (
    <ModalBase title="Quitar redondeo" description="Quitar el redondeo de un cobro, con motivo." onClose={onClose} maxWidth="max-w-md">
      <div className="space-y-3 p-4 text-sm dark:text-gray-200">
        <p data-testid="efecto-quitar-redondeo">
          {redondeo < 0
            ? `La boleta${pedidoId ? ` #${pedidoId}` : ''} vuelve a deber ${monto}.`
            : `La boleta${pedidoId ? ` #${pedidoId}` : ''} sigue saldada y los ${monto} quedan a favor del cliente.`}
          {' '}La caja de quien cobró no cambia.
        </p>
        <label className="block">
          <span className="mb-1 block font-medium">Motivo</span>
          <textarea
            value={motivo}
            onChange={e => setMotivo(e.target.value)}
            rows={2}
            className="w-full rounded-lg border px-2 py-1 dark:border-gray-600 dark:bg-gray-700"
          />
        </label>
        {error && (
          <p role="alert" className="flex items-start gap-2 text-red-700 dark:text-red-300">
            <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" /> {error}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t bg-gray-50 p-4 dark:bg-gray-800">
        <Button variant="ghost" size="md" onClick={onClose} disabled={quitar.isPending}>Cancelar</Button>
        <Button variant="danger" size="md" onClick={() => { void confirmar() }} disabled={!motivoOk || quitar.isPending}>
          {quitar.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Quitar redondeo
        </Button>
      </div>
    </ModalBase>
  )
}

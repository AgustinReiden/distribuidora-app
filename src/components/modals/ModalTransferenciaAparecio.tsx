/**
 * «Apareció la plata» (R7, decisión del dueño del 01/12): el admin deshace un «No entró» ya decidido y la
 * transferencia pasa a «Entró». Si la debía quien cobró, el cargo en Personal se revierte; si la debía el
 * cliente, el cobro vuelve a sus boletas (hasta lo que deben; lo que sobra queda a favor del cliente).
 * El motivo es obligatorio y queda guardado.
 */
import { useState } from 'react'
import ModalBase from './ModalBase'
import { Button } from '../ui/Button'
import { formatPrecio } from '../../utils/formatters'
import type { TransferenciaAVerificar } from '../../utils/transferenciasAVerificar'

export interface ModalTransferenciaAparecioProps {
  transferencia: TransferenciaAVerificar
  guardando: boolean
  onConfirmar: (motivo: string) => void
  onClose: () => void
}

export default function ModalTransferenciaAparecio({ transferencia: t, guardando, onConfirmar, onClose }: ModalTransferenciaAparecioProps) {
  const [motivo, setMotivo] = useState('')
  const listo = motivo.trim() !== '' && !guardando
  const queHace = t.decision === 'chofer'
    ? `Se le revierte a ${t.cobradoPorNombre} el cargo en su cuenta de Personal.`
    : 'El cobro vuelve a sus boletas, hasta lo que deben hoy; lo que sobre queda a favor del cliente.'
  return (
    <ModalBase title="Apareció la plata" onClose={onClose} maxWidth="max-w-md">
      <div className="p-4 space-y-3 text-sm">
        <p className="text-gray-700 dark:text-gray-300">
          {`La transferencia de ${formatPrecio(t.monto)} de ${t.clienteNombre} pasa a «Entró». ${queHace}`}
        </p>
        <div>
          <label className="block font-medium text-gray-700 dark:text-gray-300 mb-1" htmlFor="transferencia-motivo">
            ¿Por qué? <span className="text-red-500">*</span>
          </label>
          <textarea
            id="transferencia-motivo"
            value={motivo}
            onChange={e => setMotivo(e.target.value)}
            rows={2}
            placeholder="Ej: apareció en el banco el 05/12"
            className="w-full px-3 py-2 border rounded-lg resize-none dark:bg-gray-700 dark:border-gray-600 dark:text-white"
          />
        </div>
      </div>
      <div className="flex items-center justify-end gap-2 p-4 border-t bg-gray-50 dark:bg-gray-800 dark:border-gray-700">
        <Button variant="ghost" size="md" onClick={onClose} disabled={guardando}>
          Cancelar
        </Button>
        <Button variant="success" size="md" onClick={() => onConfirmar(motivo.trim())} disabled={!listo} loading={guardando}>
          {guardando ? 'Guardando…' : 'Pasar a «Entró»'}
        </Button>
      </div>
    </ModalBase>
  )
}

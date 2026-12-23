/**
 * Deshacer un «Entró» (decisión del dueño del 22/12): sólo un admin, con motivo. La transferencia vuelve a «a verificar» y la plata
 * no se mueve: la boleta sigue cobrada hasta que alguien marque «No entró». Queda quién la deshizo y por qué.
 */
import { useState } from 'react'
import ModalBase from './ModalBase'
import { Button } from '../ui/Button'
import { formatPrecio } from '../../utils/formatters'
import type { TransferenciaAVerificar } from '../../utils/transferenciasAVerificar'

export interface ModalDeshacerEntroProps {
  transferencia: TransferenciaAVerificar
  guardando: boolean
  onConfirmar: (motivo: string) => void
  onClose: () => void
}

export default function ModalDeshacerEntro({ transferencia: t, guardando, onConfirmar, onClose }: ModalDeshacerEntroProps) {
  const [motivo, setMotivo] = useState('')
  const listo = motivo.trim() !== '' && !guardando
  return (
    <ModalBase title="Deshacer el «Entró»" onClose={onClose} maxWidth="max-w-md">
      <div className="p-4 space-y-3 text-sm">
        <p className="text-gray-700 dark:text-gray-300">
          {`La transferencia de ${formatPrecio(t.monto)} de ${t.clienteNombre} vuelve a «A verificar». La boleta sigue cobrada: `
            + 'si la plata no entró, después marcala «No entró».'}
        </p>
        <div>
          <label className="block font-medium text-gray-700 dark:text-gray-300 mb-1" htmlFor="deshacer-entro-motivo">
            ¿Por qué? <span className="text-red-500">*</span>
          </label>
          <textarea
            id="deshacer-entro-motivo"
            value={motivo}
            onChange={e => setMotivo(e.target.value)}
            rows={2}
            placeholder="Ej: la que entró era de otro cliente"
            className="w-full px-3 py-2 border rounded-lg resize-none dark:bg-gray-700 dark:border-gray-600 dark:text-white"
          />
        </div>
      </div>
      <div className="flex items-center justify-end gap-2 p-4 border-t bg-gray-50 dark:bg-gray-800 dark:border-gray-700">
        <Button variant="ghost" size="md" onClick={onClose} disabled={guardando}>
          Cancelar
        </Button>
        <Button variant="primary" size="md" onClick={() => onConfirmar(motivo.trim())} disabled={!listo} loading={guardando}>
          {guardando ? 'Guardando…' : 'Volver a «A verificar»'}
        </Button>
      </div>
    </ModalBase>
  )
}

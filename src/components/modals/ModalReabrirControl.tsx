/**
 * Reabrir el control de una rendición confirmada (decisión del dueño 01/12, ola 3 #1730): siempre con el
 * motivo, que queda guardado con lo que se había contado (rendicion_reaperturas). Al volver a cerrarla con
 * otro número, lo de antes queda como lo contado originalmente y el chofer lo ve.
 */
import { useState } from 'react'
import ModalBase from './ModalBase'
import { Button } from '../ui/Button'

export interface ModalReabrirControlProps {
  /** «04/10/2026» */
  fechaCorta: string
  transportistaNombre: string
  guardando: boolean
  onReabrir: (motivo: string) => void
  onClose: () => void
}

export default function ModalReabrirControl({ fechaCorta, transportistaNombre, guardando, onReabrir, onClose }: ModalReabrirControlProps) {
  const [motivo, setMotivo] = useState('')
  const listo = motivo.trim() !== '' && !guardando
  return (
    <ModalBase title="Reabrir control" onClose={onClose} maxWidth="max-w-md">
      <div className="p-4 space-y-3">
        <p className="text-sm text-gray-700 dark:text-gray-300">
          {`¿Reabrir el control del ${fechaCorta} de ${transportistaNombre}? La rendición vuelve a quedar pendiente: se descarta lo controlado y hay que volver a cerrarla. Lo que se había contado queda guardado.`}
        </p>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1" htmlFor="reabrir-motivo">
            ¿Por qué se reabre? <span className="text-red-500">*</span>
          </label>
          <textarea
            id="reabrir-motivo"
            value={motivo}
            onChange={e => setMotivo(e.target.value)}
            rows={3}
            placeholder="Ej: un cobro de $ 5.000 en efectivo era transferencia"
            className="w-full px-3 py-2 border rounded-lg resize-none dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm"
          />
        </div>
      </div>
      <div className="flex items-center justify-end gap-2 p-4 border-t bg-gray-50 dark:bg-gray-800 dark:border-gray-700">
        <Button variant="ghost" size="md" onClick={onClose} disabled={guardando}>
          Cancelar
        </Button>
        <Button variant="primary" size="md" onClick={() => onReabrir(motivo.trim())} disabled={!listo} loading={guardando}>
          {guardando ? 'Reabriendo…' : 'Reabrir'}
        </Button>
      </div>
    </ModalBase>
  )
}

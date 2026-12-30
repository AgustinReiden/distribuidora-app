/**
 * «No entró» de una transferencia (ola 3, #1730). El encargado sólo la marca: queda para que decida un
 * admin. El admin elige, cada vez, quién la debe (decisión del dueño del 30/11): el cliente (el cobro se
 * anula y la boleta vuelve a deber) o quien cobró (va a su cuenta de Personal).
 */
import { useState } from 'react'
import ModalBase from './ModalBase'
import { Button } from '../ui/Button'
import { formatPrecio } from '../../utils/formatters'
import { explicacionQuienDebe, seDevolvioTodo, type QuienDebe, type TransferenciaAVerificar } from '../../utils/transferenciasAVerificar'

export interface ModalTransferenciaNoEntroProps {
  transferencia: TransferenciaAVerificar
  /** Sólo el admin elige quién la debe. */
  eligeQuienDebe: boolean
  /** R8: si el cobro lo registró un admin, sólo la puede deber el cliente. */
  puedeDeberQuienCobro?: boolean
  guardando: boolean
  onConfirmar: (quienDebe: QuienDebe | null, observacion: string) => void
  onClose: () => void
}

export default function ModalTransferenciaNoEntro({ transferencia: t, eligeQuienDebe, puedeDeberQuienCobro = true, guardando, onConfirmar, onClose }: ModalTransferenciaNoEntroProps) {
  const [quien, setQuien] = useState<QuienDebe | null>(null)
  const [nota, setNota] = useState('')
  const listo = !guardando && (!eligeQuienDebe || quien !== null)
  const opciones: { valor: QuienDebe; titulo: string }[] = [
    { valor: 'cliente', titulo: 'La debe el cliente' },
    ...(puedeDeberQuienCobro ? [{ valor: 'chofer' as const, titulo: `La debe quien cobró (${t.cobradoPorNombre})` }] : []),
  ]
  return (
    <ModalBase title="La transferencia no entró" onClose={onClose} maxWidth="max-w-md">
      <div className="p-4 space-y-3 text-sm">
        <p className="text-gray-700 dark:text-gray-300">
          {`${formatPrecio(seDevolvioTodo(t) ? t.monto : t.montoVivo)} de ${t.clienteNombre}, cobrada el ${t.fecha.split('-').reverse().join('/')} por ${t.cobradoPorNombre}.`}
        </p>
        {eligeQuienDebe ? (
          <fieldset className="space-y-2">
            <legend className="font-medium text-gray-700 dark:text-gray-300 mb-1">¿Quién la debe?</legend>
            {opciones.map(o => (
              <label key={o.valor} className="flex gap-2 items-start p-2 border rounded-lg dark:border-gray-600 cursor-pointer">
                <input
                  type="radio"
                  name="quien-debe"
                  value={o.valor}
                  checked={quien === o.valor}
                  onChange={() => setQuien(o.valor)}
                  className="mt-1"
                />
                <span>
                  <span className="block font-medium text-gray-800 dark:text-white">{o.titulo}</span>
                  <span className="block text-xs text-gray-500 dark:text-gray-400">
                    {explicacionQuienDebe(o.valor, t.montoVivo, t.cobradoPorNombre, formatPrecio, t.redondeoCobro)}
                  </span>
                </span>
              </label>
            ))}
            {!puedeDeberQuienCobro && (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                La cobró un admin: si no entró, la debe el cliente.
              </p>
            )}
          </fieldset>
        ) : (
          <p className="text-gray-600 dark:text-gray-400">
            {seDevolvioTodo(t)
              ? 'Ya se había devuelto todo: queda marcada «No entró» y nadie la debe.'
              : 'Queda marcada «No entró». Quién la debe (el cliente o quien cobró) lo decide un admin.'}
          </p>
        )}
        <div>
          <label className="block font-medium text-gray-700 dark:text-gray-300 mb-1" htmlFor="transferencia-nota">
            Nota (opcional)
          </label>
          <textarea
            id="transferencia-nota"
            value={nota}
            onChange={e => setNota(e.target.value)}
            rows={2}
            placeholder="Ej: no aparece en el banco a los 3 días"
            className="w-full px-3 py-2 border rounded-lg resize-none dark:bg-gray-700 dark:border-gray-600 dark:text-white"
          />
        </div>
      </div>
      <div className="flex items-center justify-end gap-2 p-4 border-t bg-gray-50 dark:bg-gray-800 dark:border-gray-700">
        <Button variant="ghost" size="md" onClick={onClose} disabled={guardando}>
          Cancelar
        </Button>
        <Button variant="danger" size="md" onClick={() => onConfirmar(eligeQuienDebe ? quien : null, nota.trim())} disabled={!listo} loading={guardando}>
          {guardando ? 'Guardando…' : 'Confirmar'}
        </Button>
      </div>
    </ModalBase>
  )
}

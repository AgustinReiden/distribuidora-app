/**
 * «Transferencias a verificar» (ola 3, #1730; decisiones del dueño del 30/11), en Rendiciones, para admin y
 * encargado. Todo cobro por transferencia nace a verificar; la rendición del efectivo cierra sin esperarlas.
 * Acá se marca cada una «Entró» o «No entró», con un aviso cuando alguna lleva X días o más sin verificar
 * (X se configura en /configuracion). Si no entró, el admin decide quién la debe.
 */
import { Suspense, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Button } from '../ui/Button'
import { formatPrecio } from '../../utils/formatters'
import { lazyWithReload } from '../../utils/lazyWithReload'
import { useNotification } from '../../contexts/NotificationContext'
import { useMarcarTransferenciaMutation, useTransferenciasAVerificarQuery } from '../../hooks/queries/useTransferenciasAVerificarQuery'
import {
  accionesTransferencia,
  textoAvisoTransferencias,
  textoDias,
  textoEstadoTransferencia,
  type QuienDebe,
  type TransferenciaAVerificar,
} from '../../utils/transferenciasAVerificar'

const ModalTransferenciaNoEntro = lazyWithReload(() => import('../modals/ModalTransferenciaNoEntro'))

export interface TransferenciasAVerificarProps {
  esAdmin: boolean
}

function fechaCorta(iso: string): string {
  return iso.split('-').reverse().join('/')
}

export default function TransferenciasAVerificar({ esAdmin }: TransferenciasAVerificarProps) {
  const notify = useNotification()
  const [todas, setTodas] = useState(false)
  const [abierta, setAbierta] = useState(false)
  const [noEntro, setNoEntro] = useState<TransferenciaAVerificar | null>(null)
  const { data, isLoading, error } = useTransferenciasAVerificarQuery(todas)
  const marcar = useMarcarTransferenciaMutation()

  const aviso = data ? textoAvisoTransferencias(data.vencidas, data.diasAviso) : null
  const pendientes = data ? data.items.filter(i => i.estado === 'a_verificar' || (i.estado === 'no_entro' && i.decision === null)).length : 0

  const marcarEntro = (t: TransferenciaAVerificar): void => {
    marcar.mutate({ id: t.id, resultado: 'entro' }, {
      onSuccess: () => notify.success(`Transferencia de ${formatPrecio(t.monto)} marcada «Entró»`),
      onError: (e: unknown) => notify.error(e instanceof Error ? e.message : 'No se pudo marcar la transferencia'),
    })
  }

  const confirmarNoEntro = (quienDebe: QuienDebe | null, observacion: string): void => {
    if (!noEntro) return
    const t = noEntro
    marcar.mutate({ id: t.id, resultado: 'no_entro', quienDebe, observacion: observacion || null }, {
      onSuccess: () => {
        setNoEntro(null)
        notify.success(quienDebe === 'cliente'
          ? 'Se anuló el cobro: la boleta vuelve a deber'
          : quienDebe === 'chofer'
            ? `Se le cargó a ${t.cobradoPorNombre} en su cuenta de Personal`
            : 'Marcada «No entró»: falta que decida un admin')
      },
      onError: (e: unknown) => notify.error(e instanceof Error ? e.message : 'No se pudo marcar la transferencia'),
    })
  }

  return (
    <section className="bg-white dark:bg-gray-800 rounded-lg p-3 shadow-sm text-sm" aria-label="Transferencias a verificar">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="text-left font-medium text-gray-800 dark:text-white"
          onClick={() => setAbierta(a => !a)}
          aria-expanded={abierta}
        >
          {`Transferencias a verificar${data ? ` (${pendientes})` : ''}`}
        </button>
        {abierta && (
          <label className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
            <input type="checkbox" checked={todas} onChange={e => setTodas(e.target.checked)} />
            Ver también las ya marcadas
          </label>
        )}
      </div>

      {aviso && (
        <p role="alert" className="mt-2 flex items-start gap-2 rounded-md bg-amber-50 dark:bg-amber-900/30 p-2 text-amber-800 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
          <span>{aviso}</span>
        </p>
      )}

      {abierta && (
        <div className="mt-2 space-y-2">
          {isLoading && <p className="text-xs text-gray-500">Cargando…</p>}
          {error && <p className="text-xs text-red-600">No se pudieron cargar las transferencias a verificar.</p>}
          {data && data.items.length === 0 && (
            <p className="text-xs text-gray-500 dark:text-gray-400">No hay transferencias para verificar.</p>
          )}
          {data?.items.map(t => {
            const acciones = accionesTransferencia(t, esAdmin)
            return (
              <div
                key={t.id}
                className={`border rounded-lg p-2 dark:border-gray-700 ${t.vencida ? 'border-amber-400 dark:border-amber-600' : ''}`}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium text-gray-800 dark:text-white">{formatPrecio(t.monto)}</span>
                  <span className={`text-xs ${t.vencida ? 'text-amber-700 dark:text-amber-300 font-medium' : 'text-gray-500 dark:text-gray-400'}`}>
                    {`${fechaCorta(t.fecha)} · ${textoDias(t.dias)}`}
                  </span>
                </div>
                <p className="text-gray-700 dark:text-gray-300">{`${t.clienteNombre} · cobró ${t.cobradoPorNombre}`}</p>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {[
                    t.pedidos.length > 0 ? `Boleta${t.pedidos.length > 1 ? 's' : ''} ${t.pedidos.map(p => `#${p}`).join(', ')}` : 'A cuenta',
                    t.referencia ? `Ref. ${t.referencia}` : null,
                    t.montoVivo !== t.monto ? `Sigue cobrado: ${formatPrecio(t.montoVivo)}` : null,
                  ].filter(Boolean).join(' · ')}
                </p>
                <p className="text-xs text-gray-600 dark:text-gray-300">
                  {textoEstadoTransferencia(t)}
                  {t.marcadaPorNombre ? ` · ${t.marcadaPorNombre}` : ''}
                  {t.observacion ? ` · ${t.observacion}` : ''}
                </p>
                {(acciones.entro || acciones.noEntro) && (
                  <div className="mt-2 flex gap-2">
                    {acciones.entro && (
                      <Button size="sm" variant="success" onClick={() => marcarEntro(t)} disabled={marcar.isPending}>
                        Entró
                      </Button>
                    )}
                    {acciones.noEntro && (
                      <Button size="sm" variant="danger" onClick={() => setNoEntro(t)} disabled={marcar.isPending}>
                        No entró
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {noEntro && (
        <Suspense fallback={null}>
          <ModalTransferenciaNoEntro
            transferencia={noEntro}
            eligeQuienDebe={accionesTransferencia(noEntro, esAdmin).eligeQuienDebe}
            guardando={marcar.isPending}
            onConfirmar={confirmarNoEntro}
            onClose={() => setNoEntro(null)}
          />
        </Suspense>
      )}
    </section>
  )
}

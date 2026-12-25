/**
 * «No se pudo entregar» desde la oficina: la ventana del chofer, registrada a nombre de la boleta
 * que se eligió. El error queda adentro de la ventana y, mientras guarda, no entra otro toque.
 */
import React, { useRef, useState } from 'react'
import ModalNoEntrega from '../modals/ModalNoEntrega'
import { useMarcarNoEntregadoMutation } from '../../hooks/queries/useMarcarNoEntregadoMutation'
import { useNotification } from '../../contexts/NotificationContext'
import type { MotivoNoEntrega } from '../../constants/motivosNoEntrega'
import { nombreDeCliente } from '../../utils/rutaAbierta'
import type { PedidoDB } from '../../types'

export interface NoEntregaDeOficinaProps {
  pedido: PedidoDB
  onCerrar: () => void
}

export default function NoEntregaDeOficina({ pedido, onCerrar }: NoEntregaDeOficinaProps): React.ReactElement {
  const mutacion = useMarcarNoEntregadoMutation()
  const notify = useNotification()
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // El estado llega tarde para un doble toque: el ref corta en el acto.
  const enVuelo = useRef(false)

  const confirmar = async (motivo: MotivoNoEntrega, nota: string): Promise<void> => {
    if (enVuelo.current) return
    enVuelo.current = true
    setGuardando(true)
    setError(null)
    try {
      await mutacion.mutateAsync({ pedidoId: pedido.id, motivo, nota })
      notify.success(`El pedido #${pedido.id} quedó como no entregado`)
      onCerrar()
    } catch (e) {
      setError((e as Error).message)
      enVuelo.current = false
      setGuardando(false)
    }
  }

  return (
    <ModalNoEntrega
      abierto
      nombreCompleto
      clienteNombre={nombreDeCliente(pedido)}
      guardando={guardando}
      error={error}
      onCancelar={() => { if (!enVuelo.current) onCerrar() }}
      onConfirmar={(motivo, nota) => { void confirmar(motivo, nota) }}
    />
  )
}

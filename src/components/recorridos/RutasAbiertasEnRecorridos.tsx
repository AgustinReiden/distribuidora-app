/**
 * El aviso de rutas abiertas en Recorridos: a la vista esté parada la pantalla en el día que esté,
 * con las mismas ventanas que Pedidos. Admin y encargado.
 */
import React, { useState } from 'react'
import AvisoRutasAbiertas from './AvisoRutasAbiertas'
import EntregaDeBoleta from '../pedidos/EntregaDeBoleta'
import NoEntregaDeOficina from '../pedidos/NoEntregaDeOficina'
import { useRutasAbiertasQuery } from '../../hooks/queries/useRutasAbiertasQuery'
import { usePlegadoDeRutas } from '../../hooks/usePlegadoDeRutas'
import { useResetOnSucursalChange } from '../../hooks/useResetOnSucursalChange'
import type { PedidoDB } from '../../types'

export interface RutasAbiertasEnRecorridosProps {
  enabled: boolean
  /** Se marcó una boleta (o se cerró la ventana): la lista de recorridos se vuelve a cargar. */
  onCerrar: () => void
}

export default function RutasAbiertasEnRecorridos({ enabled, onCerrar }: RutasAbiertasEnRecorridosProps): React.ReactElement {
  const { data: rutas = [] } = useRutasAbiertasQuery(enabled)
  const [entrega, setEntrega] = useState<{ pedido: PedidoDB; fechaInicial: string } | null>(null)
  const [noEntrega, setNoEntrega] = useState<PedidoDB | null>(null)
  const plegado = usePlegadoDeRutas(enabled ? rutas : [])

  useResetOnSucursalChange(() => {
    setEntrega(null)
    setNoEntrega(null)
  })

  return (
    <>
      {enabled && rutas.length > 0 && (
        <div className="mb-3">
          <AvisoRutasAbiertas
            rutas={rutas}
            plegado={plegado}
            onSeEntrego={(pedido, fechaInicial) => setEntrega({ pedido, fechaInicial })}
            onNoSeEntrego={setNoEntrega}
          />
        </div>
      )}
      {entrega && (
        <EntregaDeBoleta
          key={entrega.pedido.id}
          pedido={entrega.pedido}
          fechaInicial={entrega.fechaInicial}
          onCerrar={() => { setEntrega(null); onCerrar() }}
        />
      )}
      {noEntrega && (
        <NoEntregaDeOficina
          key={noEntrega.id}
          pedido={noEntrega}
          onCerrar={() => { setNoEntrega(null); onCerrar() }}
        />
      )}
    </>
  )
}

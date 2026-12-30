/** Cómo se calcula «Cuentas por Cobrar». Lo usan la solapa de Reportes y la pantalla propia. */
import React from 'react'
import { Criterio } from '../../ui/Criterio'

export function CriterioCuentasPorCobrar({ conPeriodo = false }: { conPeriodo?: boolean }): React.ReactElement {
  return (
    <Criterio className="mb-3">
      Saldo <strong>al día de hoy</strong>{conPeriodo && ', no del período'}: el aging se calcula contra la fecha de
      entrega de cada pedido y los días de crédito del cliente{conPeriodo && ', así que el período de arriba no lo afecta'}.
      Incluye clientes inactivos con deuda — un informe de deuda que esconde al que debe y ya
      no opera no sirve para cobrarle. El saldo va <strong>descontado el saldo a favor sin imputar</strong>{' '}
      del cliente (se aplica a lo más viejo primero).
    </Criterio>
  )
}

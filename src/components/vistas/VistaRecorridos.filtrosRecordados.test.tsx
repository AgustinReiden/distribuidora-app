/** 16-2: en Recorridos, el rango de las estadísticas sigue puesto al volver, con su «Limpiar». */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

vi.mock('../../hooks/queries', () => ({ useDepositoCoords: () => null }))
vi.mock('../recorridos/PanelNoEntregados', () => ({ default: () => null }))

import VistaRecorridos from './VistaRecorridos'
import { olvidarFiltrosRecordados } from '../../hooks/useFiltrosRecordados'

function montar(onFechaChange = vi.fn()) {
  return render(
    <VistaRecorridos
      recorridos={[]} loading={false} fechaSeleccionada="2020-01-01" estadisticas={null}
      onFechaChange={onFechaChange} onRefresh={vi.fn()} ambito={{ usuarioId: 'u1', sucursalId: 1 }}
    />,
  )
}

const desde = () => document.querySelectorAll<HTMLInputElement>('input[type="date"]')[1]

beforeEach(() => olvidarFiltrosRecordados())

describe('VistaRecorridos — las estadísticas al volver (16-2)', () => {
  it('siguen abiertas con su rango, y «Limpiar» vuelve a fábrica y a hoy', () => {
    const primera = montar()
    fireEvent.click(screen.getByRole('button', { name: 'Estadisticas' }))
    expect(screen.queryByRole('button', { name: 'Limpiar' })).not.toBeInTheDocument()
    const fabrica = desde().value
    fireEvent.change(desde(), { target: { value: '2020-01-01' } })
    primera.unmount()

    const onFechaChange = vi.fn()
    montar(onFechaChange)
    expect(desde()).toHaveValue('2020-01-01')
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar' }))
    expect(desde()).toHaveValue(fabrica)
    expect(onFechaChange).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Limpiar' })).not.toBeInTheDocument()
  })
})

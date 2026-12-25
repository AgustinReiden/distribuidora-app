/** 16-2: el día elegido en Recorridos sigue puesto al volver. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const { porFecha } = vi.hoisted(() => ({ porFecha: vi.fn().mockResolvedValue(undefined) }))

vi.mock('../../../lib/supabase', () => ({ supabase: { rpc: vi.fn() }, setSucursalHeader: vi.fn(), getSucursalHeader: vi.fn(() => null) }))
vi.mock('../../../hooks/supabase', () => ({
  useRecorridos: () => ({
    recorridos: [], loading: false,
    fetchRecorridosHoy: vi.fn().mockResolvedValue(undefined),
    fetchRecorridosPorFecha: porFecha,
    getEstadisticasRecorridos: vi.fn().mockResolvedValue(null),
  }),
}))
vi.mock('../../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({ isAdmin: true, user: { id: 'u1' }, currentSucursalId: 1 }),
}))
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => ({}) }))
vi.mock('../../vistas/VistaRecorridos', () => ({
  default: ({ fechaSeleccionada, onFechaChange }: { fechaSeleccionada: string; onFechaChange: (f: string) => void }) => (
    <button type="button" onClick={() => onFechaChange('2020-01-02')}>{fechaSeleccionada}</button>
  ),
}))
// El aviso de rutas abiertas tiene sus propios tests; acá no se mira (y pide proveedores).
vi.mock('../../recorridos/RutasAbiertasEnRecorridos', () => ({ default: () => null }))

import RecorridosContainer from '../RecorridosContainer'
import { olvidarFiltrosRecordados } from '../../../hooks/useFiltrosRecordados'

beforeEach(() => {
  olvidarFiltrosRecordados()
  porFecha.mockClear()
})

describe('RecorridosContainer — el día al volver (16-2)', () => {
  it('sigue puesto y se piden los recorridos de ese día', async () => {
    const primera = render(<RecorridosContainer />)
    await userEvent.setup().click(await screen.findByRole('button'))
    primera.unmount()
    porFecha.mockClear()

    render(<RecorridosContainer />)
    expect(await screen.findByRole('button')).toHaveTextContent('2020-01-02')
    expect(porFecha).toHaveBeenCalledWith('2020-01-02')
  })
})

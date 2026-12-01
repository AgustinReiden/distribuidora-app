import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

const { rpcMock } = vi.hoisted(() => ({ rpcMock: vi.fn() }))
vi.mock('../../hooks/supabase/base', () => ({ supabase: { rpc: rpcMock } }))

import DiferenciasCajaMes from './DiferenciasCajaMes'
import { nombreDelMes } from '../../utils/rendicionGastos'
import { formatPrecio } from '../../utils/formatters'

const norm = (s: string): string => s.replace(/\s/g, ' ')

beforeEach(() => {
  rpcMock.mockReset()
})

// Ola 3 (#1730, decisión del dueño 01/12): el resumen del mes de las diferencias de caja.
describe('DiferenciasCajaMes', () => {
  it('pide el mes del día y muestra «Faltantes sin imputar: $ X / Sobrante de caja: $ Y»', async () => {
    rpcMock.mockResolvedValue({ data: { mes: '2026-11-01', faltantes_sin_imputar: 2100, sobrante_caja: 5500 }, error: null })
    render(<DiferenciasCajaMes dia="2026-11-18" />)

    await waitFor(() => expect(screen.getByText(/Faltantes sin imputar/)).toBeInTheDocument())
    expect(rpcMock).toHaveBeenCalledWith('diferencias_caja_mes', { p_mes: '2026-11-01' })
    expect(norm(screen.getByText(/Faltantes sin imputar/).textContent ?? ''))
      .toBe(norm(`Faltantes sin imputar: ${formatPrecio(2100)} / Sobrante de caja: ${formatPrecio(5500)}`))
    expect(screen.getByText('Diferencias de caja de noviembre de 2026')).toBeInTheDocument()
    expect(screen.getByText(/es informativo: no es un ingreso/)).toBeInTheDocument()
  })

  it('si el server falla lo dice, sin números', async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: 'No autorizado' } })
    render(<DiferenciasCajaMes dia="2026-11-18" />)
    await waitFor(() => expect(screen.getByText(/No se pudo cargar el resumen/)).toBeInTheDocument())
    expect(screen.queryByText(/Faltantes sin imputar/)).toBeNull()
  })

  it('el nombre del mes', () => {
    expect(nombreDelMes('2026-12-01')).toBe('diciembre de 2026')
  })
})

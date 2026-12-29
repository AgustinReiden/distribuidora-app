/**
 * La fecha que propone «Armar ruta». Proponía siempre mañana: la que se armaba el sábado quedaba con
 * la fecha del domingo aunque saliera el lunes, y ese lunes el chofer no la veía en su teléfono y la
 * oficina la tenía como una ruta de ayer sin cerrar.
 */
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type { PedidoDB, PerfilDB } from '../../../types'

const { SIN_RUTA } = vi.hoisted(() => ({ SIN_RUTA: { data: null, isError: false, refetch: () => {} } }))
vi.mock('../../../hooks/queries', () => ({
  useDepositoCoords: () => ({ lat: -26.8, lng: -65.2 }),
  useDestinoCoords: () => null,
  useSetDepositoMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSetDestinoMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCambiarTransportistaRutaMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRecorridoExistenteQuery: () => SIN_RUTA,
  useRutasEnCursoQuery: () => ({ data: [], isError: false, refetch: vi.fn() }),
  useRutasEnCursoMultiQuery: () => ({ data: [], isError: false, refetch: vi.fn() }),
}))
vi.mock('../../../hooks/useOptimizarRuta', () => ({ horarioParaRutear: () => null }))

import ModalGestionRutas from '../ModalGestionRutas'

const CHOFER = { id: 't1', nombre: 'Chofer Uno' } as PerfilDB
const PEDIDO = {
  id: '1', estado: 'en_preparacion', total: 100, items: [], fecha: '2026-12-30',
  cliente: { id: 'c1', nombre_fantasia: 'Cliente 1', latitud: -27.8, longitud: -65.2 },
} as unknown as PedidoDB

type Props = ComponentProps<typeof ModalGestionRutas>

/** Abre el modal un día dado, a la hora argentina en que se arma la ruta. */
function abrir(dia: string, hora = '14:30') {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${dia}T${hora}:00-03:00`) })
  const onArmarRuta = vi.fn<Props['onArmarRuta']>()
  render(
    <ModalGestionRutas
      transportistas={[CHOFER]} pedidos={[PEDIDO]} onArmarRuta={onArmarRuta} onArmarRutaMulti={vi.fn()}
      onExportarPDF={vi.fn()} onExportarManifiesto={vi.fn()} onExportarHojaRutaYManifiesto={vi.fn()}
      onImprimirComandas={vi.fn()} onGuardarSinOptimizar={vi.fn()} onReintentarGuardado={vi.fn()}
      onClose={vi.fn()} loading={false} guardando={false} rutaOptimizada={null} error={null}
    />,
  )
  return { onArmarRuta }
}
const boton = (name: string | RegExp) => screen.getByRole('button', { name })

afterEach(() => { vi.useRealTimers() })

describe('ModalGestionRutas — la fecha que propone', () => {
  it('el sábado propone el lunes, lo dice con el día y la ruta sale con esa fecha', () => {
    const { onArmarRuta } = abrir('2027-01-02')
    expect(screen.getByDisplayValue('2027-01-04')).toBeInTheDocument()
    expect(screen.getByText(/La verá el lunes 04\/01\/2027/i)).toBeInTheDocument()
    expect(boton('Lunes')).toHaveAttribute('aria-pressed', 'true')

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 't1' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /#1 - Cliente 1/ }))
    fireEvent.click(boton(/Armar ruta del día/))
    expect(onArmarRuta).toHaveBeenCalledWith('t1', [PEDIDO], '2027-01-04', '08:00', '18:00')
  })

  it('el sábado se puede elegir igual el domingo', () => {
    abrir('2027-01-02')
    fireEvent.click(boton('Mañana'))
    expect(screen.getByDisplayValue('2027-01-03')).toBeInTheDocument()
    expect(screen.getByText(/La verá el domingo 03\/01\/2027/i)).toBeInTheDocument()
    expect(boton('Mañana')).toHaveAttribute('aria-pressed', 'true')
    expect(boton('Lunes')).toHaveAttribute('aria-pressed', 'false')
  })

  it.each([
    ['viernes', '2027-01-01', '2027-01-02'],
    ['domingo', '2027-01-03', '2027-01-04'],
    ['martes', '2027-01-05', '2027-01-06'],
  ])('el %s propone mañana, como siempre, y no agrega otro botón', (_dia, hoy, manana) => {
    abrir(hoy)
    expect(screen.getByDisplayValue(manana)).toBeInTheDocument()
    expect(boton('Mañana')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('button', { name: 'Lunes' })).not.toBeInTheDocument()
  })

  // A las 22 de Argentina en UTC ya es domingo: el día que manda es el argentino.
  it('el sábado a la noche sigue proponiendo el lunes', () => {
    abrir('2027-01-02', '22:30')
    expect(screen.getByDisplayValue('2027-01-04')).toBeInTheDocument()
  })
})

/**
 * La sucursal que arma la ruta y la reparte el mismo día (`politicas_comerciales.ruta_sale_mismo_dia`,
 * decisión del dueño, 29/12): «Armar ruta» le propone hoy en vez de mañana. Las demás siguen igual.
 */
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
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

const reloj = (dia: string, hora: string) => new Date(`${dia}T${hora}:00-03:00`)

/** Abre el modal un día y a una hora argentinos. `cambiar` es lo que llega después de abrirlo. */
function abrir(dia: string, extra: Partial<Props>, hora = '08:15') {
  vi.useFakeTimers({ toFake: ['Date'], now: reloj(dia, hora) })
  const onArmarRuta = vi.fn<Props['onArmarRuta']>()
  const modal = (p: Partial<Props>) => (
    <ModalGestionRutas
      transportistas={[CHOFER]} pedidos={[PEDIDO]} onArmarRuta={onArmarRuta} onArmarRutaMulti={vi.fn()}
      onExportarPDF={vi.fn()} onExportarManifiesto={vi.fn()} onExportarHojaRutaYManifiesto={vi.fn()}
      onImprimirComandas={vi.fn()} onGuardarSinOptimizar={vi.fn()} onReintentarGuardado={vi.fn()}
      onClose={vi.fn()} loading={false} guardando={false} rutaOptimizada={null} error={null} {...p}
    />
  )
  const { rerender } = render(modal(extra))
  return { onArmarRuta, cambiar: (p: Partial<Props>) => rerender(modal({ ...extra, ...p })) }
}
const boton = (name: string | RegExp) => screen.getByRole('button', { name })
const propone = (fecha: string) => expect(screen.getByDisplayValue(fecha)).toBeInTheDocument()

afterEach(() => { vi.useRealTimers() })

describe('ModalGestionRutas — la sucursal que reparte el mismo día', () => {
  it('propone hoy, lo dice con el día y la ruta sale con esa fecha', () => {
    const { onArmarRuta } = abrir('2027-01-05', { rutaSaleMismoDia: true })
    propone('2027-01-05')
    expect(boton('Hoy')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(/La verá el martes 05\/01\/2027/i)).toBeInTheDocument()

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 't1' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /#1 - Cliente 1/ }))
    fireEvent.click(boton(/Armar ruta del día/))
    expect(onArmarRuta).toHaveBeenCalledWith('t1', [PEDIDO], '2027-01-05', '08:00', '18:00')
  })

  it('el sábado también propone hoy, y ofrece el lunes para la que se adelanta', () => {
    abrir('2027-01-02', { rutaSaleMismoDia: true })
    propone('2027-01-02')
    fireEvent.click(boton('Lunes'))
    propone('2027-01-04')
  })

  it('el domingo no se reparte: propone el lunes', () => {
    abrir('2027-01-03', { rutaSaleMismoDia: true })
    propone('2027-01-04')
  })

  it.each([['martes', '2027-01-05', '2027-01-06'], ['sábado', '2027-01-02', '2027-01-04']])(
    'la que arma para el día siguiente no cambia: el %s propone %s → %s', (_dia, hoy, propuesta) => {
      abrir(hoy, { rutaSaleMismoDia: false })
      propone(propuesta)
    })

  it('si la configuración todavía no llegó propone mañana, y al llegar pasa a hoy', () => {
    const { cambiar } = abrir('2027-01-05', { rutaSaleMismoDia: undefined })
    propone('2027-01-06')
    cambiar({ rutaSaleMismoDia: true })
    propone('2027-01-05')
  })

  it('la fecha elegida a mano no se pisa cuando llega la configuración', () => {
    const { cambiar } = abrir('2027-01-05', { rutaSaleMismoDia: undefined })
    fireEvent.change(screen.getByDisplayValue('2027-01-06'), { target: { value: '2027-01-08' } })
    cambiar({ rutaSaleMismoDia: true })
    propone('2027-01-08')
  })

  // Armada a las 23:50 y con la ventana abierta a las 00:05: la fecha que se veía no cambia sola.
  it('pasada la medianoche con la ventana abierta, la fecha propuesta no se corre', () => {
    const { cambiar } = abrir('2027-01-05', { rutaSaleMismoDia: true }, '23:50')
    propone('2027-01-05')
    act(() => { vi.setSystemTime(reloj('2027-01-06', '00:05')) })
    cambiar({ loading: false })
    propone('2027-01-05')
  })
})

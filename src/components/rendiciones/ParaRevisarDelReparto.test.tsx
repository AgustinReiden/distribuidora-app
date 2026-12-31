/** Bordes de la parada que el sistema no aceptó, en «Para revisar». Lo aprobado está en VistaRendiciones.rechazada.aceptacion. */
import { expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ParadaRechazada, VueltaDelReparto } from '../../utils/vueltaDelReparto'

const vuelta = vi.hoisted(() => ({ data: null as unknown }))
vi.mock('../../hooks/queries/useVueltaDelRepartoQuery', () => ({ useVueltaDelRepartoQuery: () => ({ data: vuelta.data, isError: false, refetch: vi.fn() }), useDecidirDelRepartoMutation: () => ({}) }))
import ParaRevisarDelReparto from './ParaRevisarDelReparto'

const ROTA: ParadaRechazada = { id: 1, pedido_id: null, chofer_id: 'tr-1', chofer_nombre: 'Raúl', cliente_nombre: null, fecha: '2027-01-04', error: 'Falta la parada', nota: null, resultado: null, motivo: null, no_entregado: [], cobro: null, boleta: null }
const COBRADA: ParadaRechazada = { ...ROTA, pedido_id: 401, cliente_nombre: 'Kiosco Rosa', resultado: 'entregado', cobro: { tipo: 'pago', metodos: [{ forma_pago: 'efectivo', monto: 54000 }] }, boleta: { estado: 'entregado', total: 54000, debe: 54000 } }
function ver(p: ParadaRechazada): HTMLElement {
  vuelta.data = { cobros_para_revisar: [], correcciones: [], entregas_sin_aplicar: [], cobros_en_hoja: [], telefonos: [], paradas_rechazadas: [p] } satisfies VueltaDelReparto
  render(<ParaRevisarDelReparto esAdmin usuarioId="u-ana" onResuelto={() => {}} />)
  return screen.getByRole('listitem')
}

it('si no se entiende qué mandó, lo dice y se puede resolver igual', () => {
  const li = ver(ROTA)
  expect(li).toHaveTextContent(/^Cliente · Raúl · 4\/1/)
  expect(li).toHaveTextContent(/No se entiende qué había puesto: preguntale al chofer/)
  expect(li).not.toHaveTextContent(/boleta/)
  expect(screen.getByRole('button', { name: 'Dar por resuelta' })).toBeVisible()
})

it.each([['la boleta debe: antes hay que cargar el cobro', COBRADA, true], ['ya está paga', { ...COBRADA, boleta: { estado: 'entregado', total: 54000, debe: 0 } }, false], ['no cobró', { ...COBRADA, cobro: { tipo: 'queda_debiendo' as const } }, false]])('si cobró y %s', (_, p, avisa) => {
  const li = ver(p)
  if (avisa) expect(li).toHaveTextContent(/cargá el cobro en la boleta antes/)
  else expect(li).not.toHaveTextContent(/cargá el cobro/)
})

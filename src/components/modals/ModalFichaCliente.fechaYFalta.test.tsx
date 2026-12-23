/**
 * 04-7 (auditoría del 22/12/2026): la ficha contesta «¿cuándo pagué?» y «¿qué te debo?».
 *
 * - El pago mostraba el día en que se cargó. Muestra su fecha (`pago.fecha`) y, si se cargó otro
 *   día argentino, «cargado el …».
 * - La boleta mostraba sólo el total. Con deuda dice «Falta $ X» (total menos lo pagado).
 *
 * El total comprado, «Pagado» y de quién son las cifras de la ficha no cambian.
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const m = vi.hoisted(() => ({
  pedidos: [] as unknown[],
  pagos: [] as unknown[],
  auth: { perfil: { id: 'u1', rol: 'admin' }, rolesEfectivos: ['admin'] } as Record<string, unknown>,
  useFichaCliente: vi.fn(),
  eliminarPago: vi.fn(),
}))

const ESTADISTICAS = {
  totalPedidos: 3, totalCompras: 25000, pedidosPagados: 1, montoPagado: 9000,
  pedidosPendientes: 0, montoPendiente: 0, ticketPromedio: 8000, frecuenciaCompra: 1,
  diasDesdeUltimoPedido: 4, productosFavoritos: [],
}

vi.mock('../../hooks/supabase', () => ({
  useFichaCliente: (...args: unknown[]) => m.useFichaCliente(...args),
  usePagos: () => ({
    pagos: m.pagos, loading: false,
    fetchPagosCliente: vi.fn().mockResolvedValue([]),
    obtenerResumenCuenta: vi.fn().mockResolvedValue(null),
    eliminarPago: m.eliminarPago,
  }),
}))
vi.mock('../../lib/supabase', () => ({
  supabase: { rpc: vi.fn(), from: vi.fn(), auth: { getSession: vi.fn(), onAuthStateChange: vi.fn() } },
  setSucursalHeader: vi.fn(),
  getSucursalHeader: vi.fn(() => null),
}))
vi.mock('../../contexts/AuthDataContext', () => ({ useAuthData: () => m.auth }))
vi.mock('../../contexts/NotificationContext', () => ({
  useNotification: () => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))

import ModalFichaCliente from './ModalFichaCliente'
import type { ClienteDB } from '../../types'

const CLIENTE = { id: '303', nombre_fantasia: 'Kiosco Sur', limite_credito: 50000 } as unknown as ClienteDB

const pago = (extra: Record<string, unknown> = {}) => ({
  id: '9', cliente_id: '303', pedido_id: '11', monto: 4000, forma_pago: 'efectivo',
  fecha: '2026-12-14', created_at: '2026-12-18T15:00:00Z', usuario: { id: 'u1', nombre: 'Marta' }, ...extra,
})
const boleta = (id: string, extra: Record<string, unknown> = {}) => ({
  id, cliente_id: '303', created_at: '2026-12-10T15:00:00Z', fecha: '2026-12-10', estado: 'entregado',
  estado_pago: 'pendiente', total: 10000, monto_pagado: 0, tipo_factura: 'ZZ', items: [], ...extra,
})

async function abrir(solapa: 'Pagos' | 'Pedidos') {
  render(<ModalFichaCliente cliente={CLIENTE} onClose={vi.fn()} />)
  await userEvent.setup().click(screen.getByRole('button', { name: solapa }))
}
/** La línea del pago que lleva la fecha: «14/12 • efectivo». */
const lineaDelPago = (): string => screen.getByText(/ • /).textContent ?? ''
/** El renglón de una boleta: lo más grande que contiene su número y ningún otro. */
function renglon(id: string): HTMLElement {
  let nodo = screen.getByText(`#${id}`)
  while (nodo.parentElement && (nodo.parentElement.textContent?.match(/#\d+/g) ?? []).length === 1
    && !nodo.parentElement.textContent?.includes('Resumen')) nodo = nodo.parentElement
  return nodo
}

beforeEach(() => {
  vi.clearAllMocks()
  m.pedidos = []
  m.pagos = []
  m.auth = { perfil: { id: 'u1', rol: 'admin' }, rolesEfectivos: ['admin'] }
  m.useFichaCliente.mockImplementation(() => ({
    pedidosCliente: m.pedidos, estadisticas: ESTADISTICAS, loading: false, error: false,
    pedidosTotales: m.pedidos.length, refetch: vi.fn(),
  }))
})

describe('Ficha del cliente · la fecha del pago (04-7)', () => {
  it('muestra el día en que se pagó y aparte «cargado el» con el día en que se cargó', async () => {
    m.pagos = [pago()]
    await abrir('Pagos')
    expect(lineaDelPago()).toMatch(/^14\/12\b/)
    expect(document.body).toHaveTextContent(/cargado el 18\/12/)
  })

  it('si se cargó el mismo día, muestra la fecha y no dice «cargado el»', async () => {
    m.pagos = [pago({ fecha: '2026-12-18' })]
    await abrir('Pagos')
    expect(lineaDelPago()).toMatch(/^18\/12\b/)
    expect(document.body).not.toHaveTextContent(/cargado el/)
  })

  it('el pedazo de un pago a favor aplicado otro día no dice «cargado el»: ese día se aplicó, no se cargó', async () => {
    m.pagos = [pago({ pago_origen_id: '7', de_saldo_a_favor: true })]
    await abrir('Pagos')
    expect(lineaDelPago()).toMatch(/^14\/12\b/)
    expect(document.body).not.toHaveTextContent(/cargado el/)
  })

  it('el día es el argentino: cobrado y cargado el 14 a las 22:30 no dice «cargado el 15»', async () => {
    // 22:30 del 14 en Argentina ya es el 15 en UTC.
    m.pagos = [pago({ fecha: '2026-12-14', created_at: '2026-12-15T01:30:00Z' })]
    await abrir('Pagos')
    expect(lineaDelPago()).toMatch(/^14\/12\b/)
    expect(document.body).not.toHaveTextContent(/cargado el/)
  })

  it('un pago cobrado el 14 y cargado el 15 a la noche dice «cargado el 15», no el 16', async () => {
    m.pagos = [pago({ fecha: '2026-12-14', created_at: '2026-12-16T01:30:00Z' })]
    await abrir('Pagos')
    expect(lineaDelPago()).toMatch(/^14\/12\b/)
    expect(document.body).toHaveTextContent(/cargado el 15\/12/)
  })

  it('un pago viejo sin fecha propia muestra la de carga, como hasta ahora', async () => {
    m.pagos = [pago({ fecha: null })]
    await abrir('Pagos')
    expect(lineaDelPago()).toMatch(/^18\/12\b/)
    expect(document.body).not.toHaveTextContent(/cargado el/)
  })

  it('el resto del renglón sigue igual: monto, forma, referencia, quién lo cargó y la boleta', async () => {
    m.pagos = [pago({ referencia: 'TR-1' })]
    await abrir('Pagos')
    expect(lineaDelPago()).toContain('efectivo')
    expect(lineaDelPago()).toContain('Ref: TR-1')
    expect(screen.getByText(/^\$\s*4\.000,00$/)).toBeInTheDocument()
    expect(screen.getByText('Marta')).toBeInTheDocument()
    expect(screen.getByText('Pedido #11')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Anular pago' })).toBeInTheDocument()
  })
})

describe('Ficha del cliente · «Falta $ X» en cada boleta (04-7)', () => {
  it('la boleta de $ 10.000 con $ 4.000 pagados dice «Falta $ 6.000»', async () => {
    m.pedidos = [boleta('11', { monto_pagado: 4000, estado_pago: 'parcial' })]
    await abrir('Pedidos')
    expect(renglon('11')).toHaveTextContent(/Falta \$\s*6\.000,00/)
    // El total sigue a la vista.
    expect(renglon('11')).toHaveTextContent(/\$\s*10\.000,00/)
  })

  it('la boleta sin ningún pago dice que falta todo', async () => {
    m.pedidos = [boleta('12')]
    await abrir('Pedidos')
    expect(renglon('12')).toHaveTextContent(/Falta \$\s*10\.000,00/)
  })

  it('cada boleta dice lo suyo, y los centavos no se pierden', async () => {
    m.pedidos = [
      boleta('11', { monto_pagado: 4000, estado_pago: 'parcial' }),
      boleta('13', { total: 1500.5, monto_pagado: 1000.25, estado_pago: 'parcial' }),
    ]
    await abrir('Pedidos')
    expect(renglon('11')).toHaveTextContent(/Falta \$\s*6\.000,00/)
    expect(renglon('13')).toHaveTextContent(/Falta \$\s*500,25/)
  })

  it('la que todavía no se entregó y no está paga también dice cuánto falta', async () => {
    m.pedidos = [boleta('14', { estado: 'asignado' })]
    await abrir('Pedidos')
    expect(renglon('14')).toHaveTextContent(/Falta \$\s*10\.000,00/)
  })

  it('el preventista también lo ve', async () => {
    m.auth = { perfil: { id: 'pre-1', rol: 'preventista' }, rolesEfectivos: ['preventista'] }
    m.pedidos = [boleta('11', { monto_pagado: 4000, estado_pago: 'parcial' })]
    await abrir('Pedidos')
    expect(renglon('11')).toHaveTextContent(/Falta \$\s*6\.000,00/)
  })

  it.each([
    ['pagada', { monto_pagado: 10000, estado_pago: 'pagado' }],
    ['pagada con más de lo que valía', { monto_pagado: 10020, estado_pago: 'pagado' }],
    ['cancelada', { estado: 'cancelado', total: 0, monto_pagado: 0 }],
    ['de consumo interno (vale blanco)', { tipo_factura: 'VB', monto_pagado: 10000, estado_pago: 'pagado' }],
    ['de un canje', { canal: 'cambio', total: 0, monto_pagado: 0 }],
  ])('la boleta %s no dice «Falta»', async (_caso, extra) => {
    m.pedidos = [boleta('15', extra)]
    await abrir('Pedidos')
    expect(renglon('15')).not.toHaveTextContent(/Falta/)
  })
})

describe('Ficha del cliente · las cifras no cambian (04-7)', () => {
  it('«Total comprado» y «Pagado» son los de siempre, aunque haya boletas con deuda', () => {
    m.pedidos = [boleta('11', { monto_pagado: 4000, estado_pago: 'parcial' })]
    render(<ModalFichaCliente cliente={CLIENTE} onClose={vi.fn()} />)
    expect(screen.getByText('Total comprado').parentElement).toHaveTextContent(/\$\s*25\.000,00/)
    expect(screen.getByText('Pagado').parentElement?.parentElement).toHaveTextContent(/\$\s*9\.000,00/)
  })

  it('el preventista sigue viendo sus cifras: la ficha se pide con su id', () => {
    m.auth = { perfil: { id: 'pre-1', rol: 'preventista' }, rolesEfectivos: ['preventista'] }
    render(<ModalFichaCliente cliente={CLIENTE} onClose={vi.fn()} />)
    expect(m.useFichaCliente).toHaveBeenCalledWith('303', 'pre-1')
    expect(screen.getByText('Total comprado').parentElement).toHaveTextContent(/\$\s*25\.000,00/)
  })
})

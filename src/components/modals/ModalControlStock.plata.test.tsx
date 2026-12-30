/**
 * El faltante y el sobrante de un conteo, en plata: al aplicarlo y en su historial.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const m = vi.hoisted(() => ({ sesiones: [] as unknown[], valores: undefined as unknown, planilla: undefined as unknown, archivo: undefined as unknown }))
vi.mock('../../hooks/queries/useControlStockQuery', () => ({
  SESIONES_POR_PAGINA: 100,
  useControlStockSesionesQuery: () => ({ data: m.sesiones, isLoading: false, isFetching: false }),
  useControlStockDetalleQuery: () => ({ data: [], isLoading: false }),
  useControlStockValoresQuery: () => ({ data: m.valores, isLoading: false }),
  useBuscarCargaPreviaPlanilla: () => async () => null,
  leerPlanillaControlStock: async () => m.planilla,
}))
vi.mock('../../utils/excel', () => ({ exportControlStock: vi.fn(), readControlStockPlanilla: async () => m.archivo }))

import ModalControlStock from './ModalControlStock'
import ModalAjustesStockHistorial from './ModalAjustesStockHistorial'

const texto = () => (document.body.textContent ?? '').replace(/\u00a0/g, ' ')
const YERBA = { id: 1, codigo: 'Y1', nombre: 'Yerba', categoria: 'Almacén', stock: 100 }

async function aplicarConteo(plata: Record<string, number>) {
  const r = { sesion_id: 5, total_items: 1, total_altas: 0, total_bajas: 10, movidos_desde_descarga: 0, aplicados: [], no_encontrados: [], rechazados: [], ...plata }
  const user = userEvent.setup()
  render(<ModalControlStock productos={[YERBA] as never} puedeCargar onAplicar={async () => r} aplicando={false} onClose={vi.fn()} />)
  await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, new File(['x'], 'c.xlsx'))
  await user.click(await screen.findByRole('button', { name: /Aplicar ajustes/ }))
  await screen.findByText(/Ajustes aplicados/)
}
beforeEach(() => {
  m.planilla = { sucursal_id: 1, sucursal: 'Tucumán', leida_at: '2026-12-29T13:00:00Z', productos: [{ producto_id: 1, codigo: 'Y1', nombre: 'Yerba', categoria: 'Almacén', stock: 100, vendido_en_deposito: 0, tiene_que_haber: 100, en_camiones_de_hoy: 0 }] }
  m.archivo = { sucursalId: 1, sucursal: 'Tucumán', dia: '2026-12-29', camionesSalieron: true, planillaId: '6f1c2a9e-1d2b-4c3d-9e8f-0a1b2c3d4e5f', filas: [{ codigo: 'Y1', nombre: 'Yerba', stockReal: 90, stockPlanilla: 100, tieneQueHaber: 100 }], invalidas: [] }
})

describe('al aplicar el conteo', () => {
  it('dice cuánta plata falta y cuánta sobra', async () => {
    await aplicarConteo({ faltante_costo: 10000, sobrante_costo: 5000, sin_costo: 0 })
    expect(texto()).toMatch(/falt[^$]*\$ ?10\.000/i)
    expect(texto()).toMatch(/sobr[^$]*\$ ?5\.000/i)
  })
  it('avisa si hay productos sin costo', async () => {
    await aplicarConteo({ faltante_costo: 10000, sobrante_costo: 0, sin_costo: 1 })
    expect(texto()).toMatch(/1 producto sin costo/i)
  })
  it('dice que un error se corrige con otro conteo, no desde la ficha', async () => {
    await aplicarConteo({ faltante_costo: 10000, sobrante_costo: 0, sin_costo: 0 })
    expect(texto()).toMatch(/corregilo con otro conteo y no desde la ficha/i)
  })
  it('(cuidar) con un servidor de antes no inventa $ 0', async () => {
    await aplicarConteo({})
    expect(texto()).not.toMatch(/\$/)
  })
})

describe('en el historial de conteos', () => {
  const sesion = (id: number) => ({ id, fecha: '2026-12-29T12:00:00Z', usuario_id: null, total_items: 1, total_altas: 0, total_bajas: 10, observaciones: null, usuario: null })
  it('cada conteo dice su plata, y uno de antes del cambio dice «sin valorizar»', () => {
    m.sesiones = [sesion(5), sesion(4)]
    m.valores = [{ sesion_id: 5, faltante: 10000, sobrante: 0, sin_costo: 0 }]
    render(<ModalAjustesStockHistorial productos={[]} onClose={vi.fn()} />)
    const [nuevo, viejo] = screen.getAllByRole('button', { name: /1 ítem/ })
    expect(nuevo.textContent?.replace(/\u00a0/g, ' ')).toMatch(/\$ ?10\.000/)
    expect(viejo).toHaveTextContent(/sin valorizar/i)
    expect(viejo).not.toHaveTextContent('$')
  })
})

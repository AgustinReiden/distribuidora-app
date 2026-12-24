import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ProductoDB } from '../../types'
import type { AplicarControlStockInput, AplicarControlStockResult, CargaPreviaPlanilla } from '../../hooks/queries/useControlStockQuery'
import type { PlanillaControlStock, ProductoPlanillaControlStock } from '../../utils/controlStockDeposito'
import type { ControlStockPlanilla } from '../../utils/excel'

/**
 * #1295 · Una planilla de control de stock se aplica una vez. El modal manda el
 * "ID de planilla" con los ajustes, avisa ANTES de aplicar si esa planilla ya
 * se cargó (en vez del aviso de "el stock cambió", que era su propia carga), y
 * ante filas rechazadas pide una planilla nueva: el mismo archivo ya no entra.
 *
 * Y se mide contra lo que tiene que haber en el depósito: al bajar y al subir se lee
 * el servidor (no la lista de la pantalla), lo de los camiones de hoy se pregunta, y
 * lo que se movió en el medio se cuenta de nuevo.
 */

const PLANILLA: ControlStockPlanilla = {
  sucursalId: 1,
  sucursal: 'Tucumán',
  camionesSalieron: true,
  planillaId: '6f1c2a9e-1d2b-4c3d-9e8f-0a1b2c3d4e5f',
  filas: [{ codigo: 'A1', nombre: 'Agua', stockReal: 10, stockPlanilla: 12, tieneQueHaber: 12 }],
  invalidas: [],
}

const enServidor = (id: number, codigo: string, nombre: string, stock: number, over: Partial<ProductoPlanillaControlStock> = {}): ProductoPlanillaControlStock => ({
  producto_id: id, codigo, nombre, categoria: 'Bebidas', stock,
  vendido_en_deposito: 0, tiene_que_haber: stock + (over.vendido_en_deposito ?? 0), en_camiones_de_hoy: 0, ...over,
})
// Se vendieron 3 aguas desde la descarga: el stock es 9, y siguen teniendo que haber 12.
const AHORA: PlanillaControlStock = {
  sucursal_id: 1, sucursal: 'Tucumán', leida_at: '2026-12-22T13:05:00Z',
  productos: [enServidor(1, 'A1', 'Agua', 9, { vendido_en_deposito: 3 }), enServidor(2, 'B2', 'Birra', 30)],
}

const { buscarCargaPrevia, leerPlanilla, exportar, leerArchivo } = vi.hoisted(() => ({
  buscarCargaPrevia: vi.fn<(planillaId: string) => Promise<CargaPreviaPlanilla | null>>(),
  leerPlanilla: vi.fn<() => Promise<PlanillaControlStock>>(),
  exportar: vi.fn<(planilla: PlanillaControlStock, camionesSalieron: boolean) => Promise<string>>(),
  leerArchivo: vi.fn<() => Promise<ControlStockPlanilla>>(),
}))

vi.mock('../../utils/excel', () => ({
  exportControlStock: exportar,
  readControlStockPlanilla: leerArchivo,
}))

vi.mock('../../hooks/queries/useControlStockQuery', () => ({
  useBuscarCargaPreviaPlanilla: () => buscarCargaPrevia,
  leerPlanillaControlStock: leerPlanilla,
}))

import ModalControlStock from './ModalControlStock'

const PRODUCTOS = [
  { id: 1, codigo: 'A1', nombre: 'Agua', categoria: 'Bebidas', stock: 9 },
  { id: 2, codigo: 'B2', nombre: 'Birra', categoria: 'Bebidas', stock: 30 },
  { id: 3, codigo: 'C3', nombre: 'Yerba', categoria: 'Almacén', stock: 5 },
] as unknown as ProductoDB[]

const RESULTADO: AplicarControlStockResult = {
  sesion_id: 15,
  total_items: 0,
  total_altas: 0,
  total_bajas: 0,
  movidos_desde_descarga: 0,
  aplicados: [],
  no_encontrados: [],
  rechazados: [{ producto_id: 1, stock_planilla: 12, stock_contado: 10, stock_actual: 1, motivo: 'quedaria_negativo' }],
}

function renderModal(resultado: AplicarControlStockResult = RESULTADO) {
  const onAplicar = vi.fn((_: AplicarControlStockInput) => Promise.resolve(resultado))
  render(<ModalControlStock productos={PRODUCTOS} puedeCargar onAplicar={onAplicar} aplicando={false} onClose={vi.fn()} />)
  return { onAplicar, user: userEvent.setup() }
}

// El modal va en un portal: el input se busca en el documento.
async function subirPlanilla(user: ReturnType<typeof userEvent.setup>) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  await user.upload(input, new File(['x'], 'Control_Stock.xlsx'))
}

beforeEach(() => {
  buscarCargaPrevia.mockReset().mockResolvedValue(null)
  leerPlanilla.mockReset().mockResolvedValue(AHORA)
  exportar.mockReset().mockResolvedValue('id')
  leerArchivo.mockReset().mockResolvedValue(PLANILLA)
})

describe('ModalControlStock · una planilla se aplica una vez (#1295)', () => {
  it('una planilla ya cargada se avisa antes de aplicar y no se puede aplicar', async () => {
    buscarCargaPrevia.mockResolvedValue({ id: 12, fecha: '2026-10-29T18:20:00Z', total_items: 3 })
    const { user, onAplicar } = renderModal()
    await subirPlanilla(user)

    expect(await screen.findByText(/Esta planilla ya se cargó/)).toBeInTheDocument()
    expect(screen.getByText(/control N° 12, 3 producto\(s\) ajustado\(s\)/)).toBeInTheDocument()
    expect(buscarCargaPrevia).toHaveBeenCalledWith(PLANILLA.planillaId)
    // El aviso de que se movió mercadería no aparece: era la propia carga.
    expect(screen.queryByText(/desde que bajaste la planilla/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Aplicar ajustes/ })).toBeDisabled()
    expect(onAplicar).not.toHaveBeenCalled()
  })

  it('una planilla nueva manda su id con los ajustes', async () => {
    buscarCargaPrevia.mockResolvedValue(null)
    const { user, onAplicar } = renderModal()
    await subirPlanilla(user)

    await user.click(await screen.findByRole('button', { name: /Aplicar ajustes/ }))
    expect(onAplicar).toHaveBeenCalledWith({
      planillaId: PLANILLA.planillaId,
      ajustes: [{ producto_id: '1', stock_real: 10, stock_planilla: 12, tiene_que_haber: 12 }],
      camionesSalieron: true,
    })
  })

  it('sin conexión para mirar, no traba: decide el servidor', async () => {
    buscarCargaPrevia.mockRejectedValue(new Error('Sin conexión'))
    const { user } = renderModal()
    await subirPlanilla(user)

    expect(await screen.findByRole('button', { name: /Aplicar ajustes/ })).toBeEnabled()
  })

  it('las filas rechazadas piden una planilla nueva, con el producto y los números', async () => {
    buscarCargaPrevia.mockResolvedValue(null)
    const { user } = renderModal()
    await subirPlanilla(user)
    await user.click(await screen.findByRole('button', { name: /Aplicar ajustes/ }))

    expect(await screen.findByText(/descargá una planilla nueva y volvé a contarlos/)).toBeInTheDocument()
    expect(screen.getByText(/Esta planilla ya quedó cargada y no se vuelve a aplicar/)).toBeInTheDocument()
    expect(screen.getByText('Agua: se contaron 10, tenía que haber 12 y el stock libre es 1.')).toBeInTheDocument()
  })
})

describe('ModalControlStock · la descarga lee el servidor y pregunta por los camiones de hoy', () => {
  const CON_CAMION: PlanillaControlStock = {
    ...AHORA,
    productos: [enServidor(1, 'A1', 'Agua', 60, { en_camiones_de_hoy: 40 }), enServidor(3, 'C3', 'Yerba', 5, { categoria: 'Almacén' })],
  }
  const descargar = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Descargar planilla' }))
  const pregunta = () => screen.findByRole('group', { name: '¿Los camiones de hoy ya salieron?' })

  it('sin nada en los camiones baja de una, con lo del servidor y sólo las categorías elegidas', async () => {
    leerPlanilla.mockResolvedValue({ ...AHORA, productos: [...AHORA.productos, enServidor(3, 'C3', 'Yerba', 5, { categoria: 'Almacén' })] })
    const { user } = renderModal()
    await user.click(screen.getByRole('checkbox', { name: 'Almacén' }))
    await descargar(user)

    await waitFor(() => expect(exportar).toHaveBeenCalledWith(AHORA, true))
    expect(screen.queryByText(/ya salieron/)).not.toBeInTheDocument()
  })

  it('con todas las categorías elegidas entra también la de un producto que la pantalla no conoce', async () => {
    const nueva = { ...AHORA, productos: [...AHORA.productos, enServidor(9, 'Z9', 'Vela', 5, { categoria: 'Bazar' })] }
    leerPlanilla.mockResolvedValue(nueva)
    const { user } = renderModal()
    await descargar(user)
    await waitFor(() => expect(exportar).toHaveBeenCalledWith(nueva, true))
  })

  it.each([
    ['Ya salieron', true],
    ['Todavía no', false],
  ])('pregunta sin una respuesta puesta y se contesta «%s» con el teclado: ahí baja', async (respuesta, salieron) => {
    leerPlanilla.mockResolvedValue(CON_CAMION)
    const { user } = renderModal()
    await descargar(user)

    const grupo = await pregunta()
    // Adentro del modal: afuera queda detrás del overlay.
    expect(screen.getByRole('dialog')).toContainElement(grupo)
    // El foco está en la pregunta: un Enter de más no contesta.
    expect(grupo).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(exportar).not.toHaveBeenCalled()

    await user.tab()
    if (!salieron) await user.tab()
    expect(screen.getByRole('button', { name: respuesta })).toHaveFocus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(exportar).toHaveBeenCalledWith(CON_CAMION, salieron))
    // Se lee de nuevo al contestar, y el foco vuelve al botón.
    expect(leerPlanilla).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Descargar planilla' })).toHaveFocus())
  })

  it('si lo de los camiones es de una categoría que no se eligió, no pregunta', async () => {
    leerPlanilla.mockResolvedValue(CON_CAMION)
    const { user } = renderModal()
    await user.click(screen.getByRole('checkbox', { name: 'Bebidas' }))
    await descargar(user)
    await waitFor(() => expect(exportar).toHaveBeenCalledWith(expect.objectContaining({ productos: [CON_CAMION.productos[1]] }), true))
  })

  it('cambiar las categorías con la pregunta abierta la cierra sin bajar nada', async () => {
    leerPlanilla.mockResolvedValue(CON_CAMION)
    const { user } = renderModal()
    await descargar(user)
    await pregunta()
    await user.click(screen.getByRole('checkbox', { name: 'Almacén' }))
    expect(screen.queryByRole('group', { name: /camiones de hoy/ })).not.toBeInTheDocument()
    expect(exportar).not.toHaveBeenCalled()
  })

  it('sin señal no baja nada: avisa', async () => {
    leerPlanilla.mockRejectedValue(new Error('Sin conexión: no se leyó el stock de ahora.'))
    const { user } = renderModal()
    await descargar(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo descargar la planilla. Sin conexión')
    expect(exportar).not.toHaveBeenCalled()
  })
})

describe('ModalControlStock · al subirla se mira qué se movió', () => {
  const aplicar = () => screen.findByRole('button', { name: /Aplicar ajustes/ })
  const filaDe = (codigo: string, nombre: string, debia: number, contado: number) =>
    ({ codigo, nombre, stockReal: contado, stockPlanilla: debia, tieneQueHaber: debia })

  it('una venta en el medio no molesta: dice lo que tiene que haber, lo contado y cómo queda el stock', async () => {
    const { user } = renderModal()
    await subirPlanilla(user)
    expect(await screen.findByText('Tiene que haber 12, contaste 10. El stock pasa de 9 a 7.')).toBeInTheDocument()
    expect(screen.queryByText(/volvé a contar/)).not.toBeInTheDocument()
  })

  it('el que se movió se cuenta de nuevo y no se manda; el otro sí', async () => {
    leerArchivo.mockResolvedValue({ ...PLANILLA, filas: [filaDe('A1', 'Agua', 62, 62), filaDe('B2', 'Birra', 30, 28)] })
    const { user, onAplicar } = renderModal()
    await subirPlanilla(user)

    expect(await screen.findByText('Agua: tenía que haber 62 y ahora 12.')).toBeInTheDocument()
    expect(screen.getByText(/volvé a contarlos/)).toBeInTheDocument()
    await user.click(await aplicar())
    expect(onAplicar.mock.calls[0][0].ajustes.map(a => a.producto_id)).toEqual(['2'])
  })

  it('bajada con los camiones sin salir: lo recuerda, y se lo dice al servidor', async () => {
    leerPlanilla.mockResolvedValue({ ...AHORA, productos: [enServidor(1, 'A1', 'Agua', 60, { en_camiones_de_hoy: 40 })] })
    leerArchivo.mockResolvedValue({ ...PLANILLA, camionesSalieron: false, filas: [{ ...filaDe('A1', 'Agua', 100, 97), stockPlanilla: 60 }] })
    const { user, onAplicar } = renderModal()
    await subirPlanilla(user)

    expect(await screen.findByText(/Si salieron antes de contar, bajá una planilla nueva/)).toBeInTheDocument()
    await user.click(await aplicar())
    expect(onAplicar.mock.calls[0][0]).toMatchObject({
      camionesSalieron: false, ajustes: [{ stock_real: 97, stock_planilla: 60, tiene_que_haber: 100 }],
    })
  })

  it('la de otra sucursal se rechaza y dice de cuál es', async () => {
    leerPlanilla.mockResolvedValue({ ...AHORA, sucursal_id: 2, sucursal: 'Taco Pozo' })
    const { user } = renderModal()
    await subirPlanilla(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('Esta planilla es de Tucumán y estás en Taco Pozo: no se aplica nada.')
    expect(screen.queryByRole('button', { name: /Aplicar ajustes/ })).not.toBeInTheDocument()
  })

  it('el código de otro producto traba la planilla, con los dos nombres', async () => {
    leerArchivo.mockResolvedValue({ ...PLANILLA, filas: [filaDe('B2', 'Agua', 12, 10)] })
    const { user } = renderModal()
    await subirPlanilla(user)
    expect(await screen.findByText(/Corregí la planilla/)).toBeInTheDocument()
    expect(screen.getByText('«Agua» tiene el código B2, que es de «Birra».')).toBeInTheDocument()
    expect(await aplicar()).toBeDisabled()
  })

  it('lo que el servidor dejó afuera porque se movió lo dice con ese motivo', async () => {
    const { user } = renderModal({ ...RESULTADO, rechazados: [{ ...RESULTADO.rechazados[0], motivo: 'se_movio' }] })
    await subirPlanilla(user)
    await user.click(await aplicar())
    expect(await screen.findByText('Agua: se movió, volvé a contarlo.')).toBeInTheDocument()
    expect(screen.getByText('No se ajustó ningún producto')).toBeInTheDocument()
    expect(screen.queryByText(/quedaría negativo/)).not.toBeInTheDocument()
  })
})

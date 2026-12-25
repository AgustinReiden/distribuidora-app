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
  dia: '2026-12-22',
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

function renderModal(resultado: AplicarControlStockResult = RESULTADO, puedeCargar = true) {
  const onAplicar = vi.fn((_: AplicarControlStockInput) => Promise.resolve(resultado))
  const onClose = vi.fn()
  render(<ModalControlStock productos={PRODUCTOS} puedeCargar={puedeCargar} onAplicar={onAplicar} aplicando={false} onClose={onClose} />)
  return { onAplicar, onClose, user: userEvent.setup() }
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
    // Una fila que hoy no da lo que decía la planilla: sin la carga previa pediría recontarla.
    leerArchivo.mockResolvedValue({ ...PLANILLA, filas: [{ ...PLANILLA.filas[0], tieneQueHaber: 62 }] })
    const { user, onAplicar } = renderModal()
    await subirPlanilla(user)

    expect(await screen.findByText(/Esta planilla ya se cargó/)).toBeInTheDocument()
    expect(screen.getByText(/control N° 12, 3 producto\(s\) ajustado\(s\)/)).toBeInTheDocument()
    expect(buscarCargaPrevia).toHaveBeenCalledWith(PLANILLA.planillaId)
    // El aviso de que se movió mercadería no aparece: era la propia carga.
    expect(screen.queryByText(/desde que bajaste la planilla/)).not.toBeInTheDocument()
    expect(screen.queryByText(/productos contados para ajustar/)).not.toBeInTheDocument()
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

  it('cambiar las categorías con la pregunta abierta la cierra sin bajar nada, y el foco queda en la categoría', async () => {
    leerPlanilla.mockResolvedValue(CON_CAMION)
    const { user } = renderModal()
    await descargar(user)
    await pregunta()
    const almacen = screen.getByRole('checkbox', { name: 'Almacén' })
    almacen.focus()
    await user.keyboard(' ')
    expect(almacen).not.toBeChecked()
    expect(screen.queryByRole('group', { name: /camiones de hoy/ })).not.toBeInTheDocument()
    expect(almacen).toHaveFocus()
    expect(exportar).not.toHaveBeenCalled()
  })

  it('«Cancelar» cierra la pregunta sin bajar nada y devuelve el foco al botón', async () => {
    leerPlanilla.mockResolvedValue(CON_CAMION)
    const { user } = renderModal()
    await descargar(user)
    await pregunta()
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.getByRole('button', { name: 'Descargar planilla' })).toHaveFocus()
    expect(exportar).not.toHaveBeenCalled()
  })

  it('con la pregunta abierta, Escape la cancela a ella y no cierra la ventana', async () => {
    leerPlanilla.mockResolvedValue(CON_CAMION)
    const { user, onClose } = renderModal()
    await descargar(user)
    await pregunta()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: /camiones de hoy/ })).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('el encargado la baja y no la puede subir', async () => {
    const { user } = renderModal(RESULTADO, false)
    expect(document.querySelector('input[type="file"]')).toBeNull()
    await descargar(user)
    await waitFor(() => expect(exportar).toHaveBeenCalled())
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
    expect(screen.getByRole('status')).toHaveTextContent(/Entró o salió mercadería de 1 producto.*volvé a contarlos/)
    await user.click(await aplicar())
    expect(onAplicar.mock.calls[0][0].ajustes.map(a => a.producto_id)).toEqual(['2'])
  })

  it('al terminar sigue diciendo cuáles había que volver a contar', async () => {
    leerArchivo.mockResolvedValue({ ...PLANILLA, filas: [filaDe('A1', 'Agua', 62, 62), filaDe('B2', 'Birra', 30, 28)] })
    const { user } = renderModal({ ...RESULTADO, total_items: 1, total_bajas: 2, rechazados: [] })
    await subirPlanilla(user)
    await user.click(await aplicar())

    expect(await screen.findByText('Ajustes aplicados')).toBeInTheDocument()
    expect(screen.getByText(/1 producto\(s\) no se ajustaron: entró o salió mercadería/)).toBeInTheDocument()
    expect(screen.getByText('Agua: se movió, volvé a contarlo.')).toBeInTheDocument()
    expect(screen.getByText(/descargá una planilla nueva y volvé a contarlos/)).toBeInTheDocument()
  })

  it('el que quedaría negativo no cuenta como para ajustar, y si es el único no deja aplicar', async () => {
    leerArchivo.mockResolvedValue({ ...PLANILLA, filas: [filaDe('A1', 'Agua', 12, 1)] })
    const { user } = renderModal()
    await subirPlanilla(user)
    expect(await screen.findByText(/No se aplica: el stock libre es 9 y quedaría en -2/)).toBeInTheDocument()
    expect(screen.getByText(/productos contados para ajustar/)).toHaveTextContent('0 de 1 productos contados para ajustar.')
    expect(await aplicar()).toBeDisabled()
  })

  it('dice cuántos dieron justo: los que no se van a tocar también se contaron', async () => {
    leerArchivo.mockResolvedValue({ ...PLANILLA, filas: [filaDe('A1', 'Agua', 12, 12), filaDe('B2', 'Birra', 30, 28)] })
    const { user } = renderModal()
    await subirPlanilla(user)
    expect(await screen.findByText(/productos contados para ajustar/)).toHaveTextContent('1 de 2 productos contados para ajustar. 1 dio justo.')
  })

  it('con otro para ajustar, el que quedaría negativo se manda igual: decide el servidor', async () => {
    leerArchivo.mockResolvedValue({ ...PLANILLA, filas: [filaDe('A1', 'Agua', 12, 1), filaDe('B2', 'Birra', 30, 28)] })
    const { user, onAplicar } = renderModal()
    await subirPlanilla(user)
    expect(await screen.findByText(/productos contados para ajustar/)).toHaveTextContent('1 de 2 productos contados para ajustar.')
    await user.click(await aplicar())
    expect(onAplicar.mock.calls[0][0].ajustes.map(a => a.producto_id)).toEqual(['1', '2'])
  })

  it('una venta, una edición o una cancelación en el medio: el resultado no dice que hubo ventas', async () => {
    const { user } = renderModal({ ...RESULTADO, total_items: 1, movidos_desde_descarga: 1, rechazados: [] })
    await subirPlanilla(user)
    await user.click(await aplicar())
    expect(await screen.findByText('En 1 producto(s) cambiaron las ventas desde la descarga: el ajuste ya lo tiene en cuenta.')).toBeInTheDocument()
  })

  it('bajada con los camiones sin salir: lo recuerda, y se lo dice al servidor', async () => {
    leerPlanilla.mockResolvedValue({ ...AHORA, productos: [enServidor(1, 'A1', 'Agua', 60, { en_camiones_de_hoy: 40 })] })
    leerArchivo.mockResolvedValue({ ...PLANILLA, camionesSalieron: false, filas: [{ ...filaDe('A1', 'Agua', 100, 97), stockPlanilla: 60 }] })
    const { user, onAplicar } = renderModal()
    await subirPlanilla(user)

    expect(await screen.findByRole('status')).toHaveTextContent(/Si salieron antes de contar, bajá una planilla nueva/)
    await user.click(await aplicar())
    expect(onAplicar.mock.calls[0][0]).toMatchObject({
      camionesSalieron: false, ajustes: [{ stock_real: 97, stock_planilla: 60, tiene_que_haber: 100 }],
    })
  })

  describe('bajada con «Todavía no» y subida otro día', () => {
    // Ayer: 80 aguas libres y 20 en la ruta de mañana, que hoy es la de hoy y ya se las llevó. Se contaron 80, y está bien.
    beforeEach(() => {
      leerPlanilla.mockResolvedValue({ ...AHORA, productos: [enServidor(1, 'A1', 'Agua', 80, { en_camiones_de_hoy: 20 }), enServidor(2, 'B2', 'Birra', 30)] })
      leerArchivo.mockResolvedValue({
        ...PLANILLA, dia: '2026-12-21', camionesSalieron: false,
        filas: [{ ...filaDe('A1', 'Agua', 100, 80), stockPlanilla: 80 }, filaDe('B2', 'Birra', 30, 28)],
      })
    })

    it('lo de la ruta que era de mañana se cuenta de nuevo: no es un faltante de 20', async () => {
      const { user, onAplicar } = renderModal()
      await subirPlanilla(user)
      expect(await screen.findByText('Agua: tenía que haber 100 y ahora 80.')).toBeInTheDocument()
      expect(screen.queryByText('-20')).not.toBeInTheDocument()
      // El aviso de «los camiones de hoy» hablaba de los de ayer.
      expect(screen.queryByText(/camiones de hoy no habían salido/)).not.toBeInTheDocument()
      await user.click(await aplicar())
      expect(onAplicar.mock.calls[0][0]).toMatchObject({ camionesSalieron: true, ajustes: [{ producto_id: '2' }] })
    })

    it('si se deja la ventana abierta y se aplica al otro día, el servidor también los da por salidos', async () => {
      leerArchivo.mockResolvedValue({ ...PLANILLA, camionesSalieron: false, filas: [{ ...filaDe('A1', 'Agua', 100, 97), stockPlanilla: 80 }] })
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T22:00:00Z') })
      try {
        const { user, onAplicar } = renderModal()
        await subirPlanilla(user)
        const boton = await aplicar()
        vi.setSystemTime(new Date('2026-12-23T11:00:00Z'))
        await user.click(boton)
        expect(onAplicar.mock.calls[0][0].camionesSalieron).toBe(true)
      } finally { vi.useRealTimers() }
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

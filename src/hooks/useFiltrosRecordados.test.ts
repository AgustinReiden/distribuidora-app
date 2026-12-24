/**
 * Volver a una pantalla y encontrar la búsqueda y los filtros como estaban (16-2): en memoria, por
 * pantalla + usuario + sucursal, sólo lo que difiere de fábrica y sólo durante el día argentino.
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  olvidarFiltrosRecordados,
  useFiltrosRecordados,
  usePaginaPorAmbito,
  useSoltarFiltroHuerfano,
  type AmbitoFiltros,
} from './useFiltrosRecordados'
import { fechaHaceDias, fechaLocalISO } from '../utils/formatters'

const fabrica = () => ({ estado: 'todos', desde: fechaHaceDias(7) as string | null, hasta: fechaLocalISO() })
const ANA: AmbitoFiltros = { usuarioId: 'u-ana', sucursalId: 1 }

const montar = (ambito: AmbitoFiltros = ANA, pantalla = 'prueba') =>
  renderHook((a: AmbitoFiltros) => useFiltrosRecordados(pantalla, a, fabrica), { initialProps: ambito })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-03-10T15:00:00Z'))
  olvidarFiltrosRecordados()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useFiltrosRecordados', () => {
  it('arranca de fábrica y sin cambios', () => {
    const { result } = montar()
    expect(result.current.filtros).toEqual({ estado: 'todos', desde: '2026-03-03', hasta: '2026-03-10' })
    expect(result.current.hayCambios).toBe(false)
  })

  it('al volver a la pantalla están los filtros que se habían puesto', () => {
    const primera = montar()
    act(() => primera.result.current.cambiar({ estado: 'pendientes' }))
    expect(primera.result.current.hayCambios).toBe(true)
    primera.unmount()

    const vuelta = montar()
    expect(vuelta.result.current.filtros.estado).toBe('pendientes')
    expect(vuelta.result.current.hayCambios).toBe(true)
  })

  it('es por pantalla: otra pantalla arranca de fábrica', () => {
    const primera = montar()
    act(() => primera.result.current.cambiar({ estado: 'pendientes' }))
    primera.unmount()

    expect(montar(ANA, 'otra').result.current.filtros.estado).toBe('todos')
  })

  it('otro usuario arranca limpio y lo guardado se olvida', () => {
    const primera = montar()
    act(() => primera.result.current.cambiar({ estado: 'pendientes' }))
    primera.unmount()

    const otro = montar({ usuarioId: 'u-beto', sucursalId: 1 })
    expect(otro.result.current.filtros.estado).toBe('todos')
    otro.unmount()

    expect(montar().result.current.filtros.estado).toBe('todos')
  })

  it('al cambiar de sucursal con la pantalla abierta vuelve a fábrica y olvida lo guardado', () => {
    const vista = montar()
    act(() => vista.result.current.cambiar({ estado: 'pendientes' }))

    vista.rerender({ usuarioId: 'u-ana', sucursalId: 2 })
    expect(vista.result.current.filtros.estado).toBe('todos')

    vista.rerender(ANA)
    expect(vista.result.current.filtros.estado).toBe('todos')
  })

  it('al cambiar de sucursal puede conservar lo que no depende de ella', () => {
    const vista = renderHook(
      (a: AmbitoFiltros) =>
        useFiltrosRecordados('prueba', a, fabrica, { alCambiarDeSucursal: ({ desde: _desde, ...resto }) => resto }),
      { initialProps: ANA },
    )
    act(() => vista.result.current.cambiar({ estado: 'pendientes', desde: '2026-01-01' }))

    vista.rerender({ usuarioId: 'u-ana', sucursalId: 2 })
    expect(vista.result.current.filtros).toEqual({ estado: 'pendientes', desde: '2026-03-03', hasta: '2026-03-10' })
  })

  it('las fechas de fábrica no se guardan: al volver se calculan de nuevo', () => {
    const primera = montar()
    // Tocar una fecha y dejarla como venía no es un cambio.
    act(() => primera.result.current.cambiar({ desde: '2026-01-01' }))
    act(() => primera.result.current.cambiar({ desde: '2026-03-03', estado: 'pendientes' }))
    primera.unmount()

    vi.setSystemTime(new Date('2026-03-10T23:00:00Z'))
    const vuelta = montar()
    expect(vuelta.result.current.filtros).toEqual({ estado: 'pendientes', desde: '2026-03-03', hasta: '2026-03-10' })
  })

  it('una fecha borrada a propósito se conserva', () => {
    const primera = montar()
    act(() => primera.result.current.cambiar({ desde: null }))
    primera.unmount()

    expect(montar().result.current.filtros.desde).toBeNull()
  })

  it('vence al cambiar el día argentino, no el de UTC', () => {
    const primera = montar()
    act(() => primera.result.current.cambiar({ estado: 'pendientes' }))
    primera.unmount()

    // Las 22 de Argentina: en UTC ya es el día siguiente.
    vi.setSystemTime(new Date('2026-03-11T01:00:00Z'))
    const deNoche = montar()
    expect(deNoche.result.current.filtros.estado).toBe('pendientes')
    deNoche.unmount()

    vi.setSystemTime(new Date('2026-03-11T12:00:00Z'))
    expect(montar().result.current.filtros).toEqual({ estado: 'todos', desde: '2026-03-04', hasta: '2026-03-11' })
  })

  it('limpiar vuelve todo a fábrica y no deja nada guardado', () => {
    const primera = montar()
    act(() => primera.result.current.cambiar({ estado: 'pendientes', desde: '2026-01-01' }))
    act(() => primera.result.current.limpiar())
    expect(primera.result.current.filtros).toEqual(fabrica())
    expect(primera.result.current.hayCambios).toBe(false)
    primera.unmount()

    expect(montar().result.current.filtros.estado).toBe('todos')
  })

  it('sin usuario o sin sucursal no guarda nada', () => {
    const primera = montar({ usuarioId: null, sucursalId: 1 })
    act(() => primera.result.current.cambiar({ estado: 'pendientes' }))
    expect(primera.result.current.filtros.estado).toBe('pendientes')
    primera.unmount()

    expect(montar({ usuarioId: null, sucursalId: 1 }).result.current.filtros.estado).toBe('todos')
  })

  it('dos cambios seguidos se suman', () => {
    const vista = montar()
    act(() => {
      vista.result.current.cambiar({ estado: 'pendientes' })
      vista.result.current.cambiar(actual => ({ desde: actual.hasta }))
    })
    expect(vista.result.current.filtros).toEqual({ estado: 'pendientes', desde: '2026-03-10', hasta: '2026-03-10' })
  })
})

describe('usePaginaPorAmbito', () => {
  it('vuelve a la 1 al cambiar de sucursal', () => {
    const vista = renderHook((a: AmbitoFiltros) => usePaginaPorAmbito(a), { initialProps: ANA })
    act(() => vista.result.current[1](4))
    expect(vista.result.current[0]).toBe(4)

    vista.rerender({ usuarioId: 'u-ana', sucursalId: 2 })
    expect(vista.result.current[0]).toBe(1)
  })
})

describe('useSoltarFiltroHuerfano', () => {
  it('suelta un id que no está en la lista, recién cuando la lista llegó', () => {
    const soltar = vi.fn()
    const vista = renderHook(
      ({ valor, lista }) => useSoltarFiltroHuerfano(valor, lista, soltar, ['todos']),
      { initialProps: { valor: '9', lista: [] as string[] } },
    )
    expect(soltar).not.toHaveBeenCalled()

    vista.rerender({ valor: '9', lista: ['1', '2'] })
    expect(soltar).toHaveBeenCalledTimes(1)
  })

  it('deja el valor neutro y el que sí está', () => {
    const soltar = vi.fn()
    renderHook(() => useSoltarFiltroHuerfano('todos', ['1'], soltar, ['todos']))
    renderHook(() => useSoltarFiltroHuerfano('1', ['1'], soltar, ['todos']))
    expect(soltar).not.toHaveBeenCalled()
  })
})

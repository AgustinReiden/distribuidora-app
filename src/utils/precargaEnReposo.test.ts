import { afterEach, describe, expect, it, vi } from 'vitest'
import { precargarEnReposo } from './precargaEnReposo'

const enReposo: Array<() => void> = []

afterEach(() => {
  enReposo.length = 0
  vi.unstubAllGlobals()
})

function stubReposo(): void {
  vi.stubGlobal('requestIdleCallback', (cb: () => void) => {
    enReposo.push(cb)
    return enReposo.length
  })
  vi.stubGlobal('cancelIdleCallback', (id: number) => {
    enReposo[id - 1] = () => {}
  })
}

describe('precargarEnReposo', () => {
  it('no baja nada al pedirlo: espera a que el navegador quede libre', () => {
    stubReposo()
    const carga = vi.fn(() => Promise.resolve())
    precargarEnReposo([carga])
    expect(carga).not.toHaveBeenCalled()
    enReposo.forEach((cb) => cb())
    expect(carga).toHaveBeenCalledTimes(1)
  })

  it('si el que la pidió se desmonta antes, no baja nada', () => {
    stubReposo()
    const carga = vi.fn(() => Promise.resolve())
    const cancelar = precargarEnReposo([carga])
    cancelar()
    enReposo.forEach((cb) => cb())
    expect(carga).not.toHaveBeenCalled()
  })

  it('un fallo al bajar no rompe nada (el lazy del modal se encarga al abrirlo)', async () => {
    stubReposo()
    const carga = vi.fn(() => Promise.reject(new Error('Failed to fetch dynamically imported module')))
    precargarEnReposo([carga])
    expect(() => enReposo.forEach((cb) => cb())).not.toThrow()
    await Promise.resolve()
    expect(carga).toHaveBeenCalledTimes(1)
  })

  it('con ahorro de datos no precarga', () => {
    stubReposo()
    vi.stubGlobal('navigator', { ...navigator, connection: { saveData: true } })
    const carga = vi.fn(() => Promise.resolve())
    precargarEnReposo([carga])
    enReposo.forEach((cb) => cb())
    expect(carga).not.toHaveBeenCalled()
  })
})

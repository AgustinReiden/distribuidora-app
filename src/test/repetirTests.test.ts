/**
 * El pre-commit repite solos, una vez, los archivos que no terminaron bien
 * (`scripts/tests-con-repeticion.mjs`). Lo que se cuida acá es que la repetición no dé por bueno
 * algo que no se corrió o un error que no es de ningún archivo.
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error -- módulo .mjs de scripts/, sin tipos
import { MAX_ARCHIVOS_A_REPETIR, queRepetir, sinResolver } from '../../scripts/lib/repetirTests.mjs'

interface Informe {
  motivo: string
  archivos: string[]
  estados: Record<string, string>
  erroresSueltos: Array<{ archivo: string | null; mensaje: string }>
}
const informe = (cambios: Partial<Informe> = {}): Informe => ({
  motivo: 'failed', archivos: ['a', 'b', 'c'], estados: { a: 'passed', b: 'skipped', c: 'passed' }, erroresSueltos: [], ...cambios,
})

describe('qué se repite', () => {
  it('sólo los que quedaron en rojo', () => {
    expect(queRepetir(informe({ estados: { a: 'passed', b: 'failed', c: 'skipped' } }))).toEqual({ repetir: ['b'], freno: null })
  })

  it('también el que no llegó a arrancar: no está en rojo, no está', () => {
    const r = queRepetir(informe({
      estados: { a: 'passed', b: 'passed' },
      erroresSueltos: [{ archivo: null, mensaje: '[vitest-pool]: Failed to start forks worker for test files c.' }],
    }))
    expect(r).toEqual({ repetir: ['c'], freno: null })
  })

  it('y el que se cayó a mitad', () => {
    const r = queRepetir(informe({
      estados: { a: 'passed', b: 'failed', c: 'pending' }, erroresSueltos: [{ archivo: null, mensaje: '[vitest-pool]: Worker forks emitted error.' }],
    }))
    expect(r).toEqual({ repetir: ['b', 'c'], freno: null })
  })

  it('y el que tuvo un error fuera de sus tests, aunque hayan pasado', () => {
    expect(queRepetir(informe({ erroresSueltos: [{ archivo: 'a', mensaje: 'promesa sin catch' }] })))
      .toEqual({ repetir: ['a'], freno: null })
  })
})

describe('cuándo corta sin repetir', () => {
  it.each([
    ['no hay informe', null, /antes de dejar su informe/],
    ['la interrumpieron', informe({ motivo: 'interrupted', estados: {} }), /se interrumpió/],
    ['un error que no es de ningún archivo', informe({ estados: { a: 'failed' }, erroresSueltos: [{ archivo: null, mensaje: 'explotó el setup' }] }), /explotó el setup/],
    ['falló sin nada en rojo', informe(), /sin ningún archivo en rojo/],
    ['un proceso se cayó después de pasar y otro archivo quedó en rojo', informe({
      estados: { a: 'passed', b: 'failed', c: 'passed' }, erroresSueltos: [{ archivo: null, mensaje: '[vitest-pool]: Worker forks emitted error.' }],
    }), /ya había pasado/],
  ])('%s', (_caso, i, motivo) => {
    const r = queRepetir(i)
    expect(r.repetir).toEqual([])
    expect(r.freno).toMatch(motivo)
  })

  it('demasiados en rojo: es el cambio, no la máquina', () => {
    const archivos = Array.from({ length: MAX_ARCHIVOS_A_REPETIR + 1 }, (_, i) => `f${i}`)
    expect(queRepetir(informe({ archivos, estados: {} })).freno).toMatch(/no se repite/)
    expect(queRepetir(informe({ archivos: archivos.slice(1), estados: {} })).repetir).toHaveLength(MAX_ARCHIVOS_A_REPETIR)
  })
})

describe('si la repetición alcanza', () => {
  const segunda = (cambios: Partial<Informe> = {}) => informe({ motivo: 'passed', archivos: ['b', 'c'], estados: { b: 'passed', c: 'passed' }, ...cambios })

  it('pasaron todos', () => {
    expect(sinResolver(['b', 'c'], segunda())).toEqual([])
  })

  it('nombra sólo al que volvió a fallar', () => {
    expect(sinResolver(['b', 'c'], segunda({ motivo: 'failed', estados: { b: 'passed', c: 'failed' } }))).toEqual(['c'])
  })

  it.each([
    ['uno no se volvió a correr', segunda({ archivos: ['b'], estados: { b: 'passed' } }), ['c']],
    ['no dejó informe', null, ['b', 'c']],
    ['quedó un error suelto', segunda({ motivo: 'failed', erroresSueltos: [{ archivo: 'b', mensaje: 'x' }] }), ['b', 'c']],
  ])('no alcanza si %s', (_caso, i, quedan) => {
    expect(sinResolver(['b', 'c'], i)).toEqual(quedan)
  })
})

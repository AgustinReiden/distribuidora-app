/**
 * El vidrio se monta tarde (useVidrioMontable): sólo con el navegador libre y el
 * host a la vista. El estado del módulo (el reposo, el observador) es global, y
 * cada archivo de test tiene su propio grafo de módulos: el orden de este archivo
 * importa.
 */
import { act, render, screen } from '@testing-library/react'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { Button } from './Button'
import { SinVidrio } from './vidrio'

const enReposo: Array<() => void> = []
const observados = new Map<Element, (entradas: IntersectionObserverEntry[]) => void>()

class ObservadorFalso {
  constructor(private avisar: (entradas: IntersectionObserverEntry[]) => void) {}
  observe(el: Element) { observados.set(el, this.avisar) }
  unobserve(el: Element) { observados.delete(el) }
  disconnect() {}
}

vi.stubGlobal('IntersectionObserver', ObservadorFalso)
vi.stubGlobal('requestIdleCallback', (cb: () => void) => { enReposo.push(cb); return 1 })
afterAll(() => { vi.unstubAllGlobals() })

// Corre todos los ratos libres pendientes, también los que se piden después
// (la fila pide el siguiente al atender uno, y un host pide su turno en un
// efecto, que corre al cerrar cada `act`).
const reposar = () => {
  while (enReposo.length) act(() => enReposo.splice(0).forEach((cb) => cb()))
}

const verse = (el: Element) =>
  act(() => observados.get(el)?.([{ target: el, isIntersecting: true } as unknown as IntersectionObserverEntry]))

describe('useVidrioMontable', () => {
  it('no monta nada al abrir: espera el reposo Y que el botón esté a la vista', () => {
    render(<Button>Guardar</Button>)
    const boton = screen.getByRole('button', { name: 'Guardar' })
    expect(boton).not.toHaveAttribute('data-glass-host')

    // A la vista, pero el navegador todavía no quedó libre.
    verse(boton)
    expect(boton).not.toHaveAttribute('data-glass-host')

    reposar()
    expect(boton).toHaveAttribute('data-glass-host')
  })

  it('con el reposo ya pasado, un botón nuevo espera a verse', () => {
    render(<Button>Confirmar</Button>)
    const boton = screen.getByRole('button', { name: 'Confirmar' })
    expect(boton).not.toHaveAttribute('data-glass-host')
    verse(boton)
    // Visto, espera su turno: un rato libre propio.
    expect(boton).not.toHaveAttribute('data-glass-host')
    reposar()
    expect(boton).toHaveAttribute('data-glass-host')
    // Una vez montado, deja de observarse.
    expect(observados.has(boton)).toBe(false)
  })

  it('los que se ven juntos montan de a uno, cada uno en su rato libre', () => {
    render(
      <>
        <Button>Uno</Button>
        <Button>Dos</Button>
        <Button>Tres</Button>
      </>
    )
    const botones = ['Uno', 'Dos', 'Tres'].map((n) => screen.getByRole('button', { name: n }))
    botones.forEach(verse)
    const montados = () => botones.filter((b) => b.hasAttribute('data-glass-host')).length
    expect(montados()).toBe(0)
    act(() => enReposo.splice(0, 1).forEach((cb) => cb()))
    expect(montados()).toBe(1)
    act(() => enReposo.splice(0, 1).forEach((cb) => cb()))
    expect(montados()).toBe(2)
    reposar()
    expect(montados()).toBe(3)
  })

  it('un botón sin vidrio (en una tabla) ni se observa', () => {
    render(
      <SinVidrio.Provider value>
        <Button>Editar fila</Button>
      </SinVidrio.Provider>
    )
    const boton = screen.getByRole('button', { name: 'Editar fila' })
    expect(observados.has(boton)).toBe(false)
    expect(boton).not.toHaveAttribute('data-glass-host')
  })
})

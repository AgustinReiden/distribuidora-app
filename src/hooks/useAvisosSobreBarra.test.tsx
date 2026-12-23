/**
 * Tests de `useAvisosSobreBarra`: cuánto suben los avisos para no tapar una barra pegada abajo. jsdom no calcula layout: el lugar
 * de la barra se dicta acá, y los píxeles de verdad se miran en el navegador.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useRef } from 'react'
import { fireEvent, render } from '@testing-library/react'
import { useAvisosSobreBarra } from './useAvisosSobreBarra'

const valor = () => document.documentElement.style.getPropertyValue('--barra-pegada-h')

let lugar = { top: 0, bottom: 0 }
function Pantalla({ conBarra = true }: { conBarra?: boolean }) {
  const barra = useRef<HTMLDivElement>(null)
  useAvisosSobreBarra(barra)
  return conBarra ? <div ref={barra} data-testid="barra" /> : null
}
/** La barra mide 64 px y le quedan `debajo` px hasta el borde de la ventana. */
function barraA(debajo: number) {
  lugar = { top: window.innerHeight - debajo - 64, bottom: window.innerHeight - debajo }
}

vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => lugar as DOMRect)
afterEach(() => document.documentElement.style.removeProperty('--barra-pegada-h'))

describe('useAvisosSobreBarra', () => {
  it('pegada al borde, suben hasta el techo de la barra, descontando lo que ya suben por la barra del celular', () => {
    barraA(0)
    render(<Pantalla />)
    expect(valor()).toBe('max(0px, 64px - var(--bottom-nav-h))')
  })

  it('al final de la lista la barra ya no está pegada: suben lo que haga falta para pasarla', () => {
    barraA(0)
    render(<Pantalla />)
    barraA(40)
    fireEvent.scroll(window)
    expect(valor()).toBe('max(0px, 104px - var(--bottom-nav-h))')
  })

  it('fuera de la ventana o lejos del borde no los mueve', () => {
    for (const debajo of [-200, 400, window.innerHeight + 10]) {
      barraA(debajo)
      const { unmount } = render(<Pantalla />)
      expect(valor()).toBe('')
      unmount()
    }
  })

  it('vuelven a su lugar cuando la barra se va o la pantalla se cierra', () => {
    barraA(0)
    const { rerender, unmount } = render(<Pantalla />)
    rerender(<Pantalla conBarra={false} />)
    expect(valor()).toBe('')
    rerender(<Pantalla />)
    expect(valor()).not.toBe('')
    unmount()
    expect(valor()).toBe('')
  })
})

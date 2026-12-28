/** El aviso de caja cerrada sólo aconseja lo que se puede hacer: no hay fecha posterior a hoy que valga. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { fechaLocalISO, sumarDiasAFechaISO } from '../../utils/formatters'
import AvisoRendicionCerrada from './AvisoRendicionCerrada'

const hoy = fechaLocalISO()
const texto = (hasta: string | null, sePuedeElegir = false) => {
  render(<AvisoRendicionCerrada de="Raúl" esAdmin hasta={hasta} sePuedeElegir={sePuedeElegir} />)
  return screen.getByRole('alert').textContent
}

afterEach(cleanup)

describe('AvisoRendicionCerrada · qué aconseja', () => {
  it('cerrada hasta antes de hoy: también una fecha posterior', () => {
    expect(texto(sumarDiasAFechaISO(hoy, -1), true))
      .toContain('Cambiá «Quién cobró» si la plata la recibió otra persona, elegí una fecha posterior o reabrí esa caja.')
  })

  it('cerrada hasta hoy: no nombra una fecha posterior', () => {
    expect(texto(hoy, true)).toContain('Cambiá «Quién cobró» si la plata la recibió otra persona o reabrí esa caja.')
  })

  it('cerrada hasta hoy y sin a quién cambiar: queda reabrir', () => {
    expect(texto(hoy)).toContain('Reabrí esa caja.')
    expect(screen.getByRole('alert').textContent).not.toMatch(/fecha posterior/)
  })
})

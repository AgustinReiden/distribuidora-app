/**
 * Issue 1831: si el archivo del vidrio no baja (primera visita con mala señal), el efecto no se dibuja
 * y el botón y las pestañas siguen andando. Antes la falla del `lazy` tiraba la pantalla entera.
 */
import '@testing-library/jest-dom/vitest'
import { Component, Suspense, type ReactNode } from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('./vidrio-carga', () => {
  throw new Error('Failed to fetch dynamically imported module')
})

import { CapaDeVidrio, LenteDeVidrio } from './vidrio-diferido'

/** El ErrorBoundary de la app, en chico. */
class Red extends Component<{ children: ReactNode }, { roto: boolean }> {
  state = { roto: false }
  static getDerivedStateFromError() {
    return { roto: true }
  }
  render() {
    return this.state.roto ? <p>Error de conexión</p> : this.props.children
  }
}

describe('vidrio-diferido sin el archivo del efecto', () => {
  it.each([
    ['la capa de los botones', () => <CapaDeVidrio material="tinted" />],
    ['la lente de las pestañas', () => <LenteDeVidrio value={null} />],
  ])('%s no se dibuja y el botón sigue y responde', async (_que, efecto) => {
    const alTocar = vi.fn()
    const user = userEvent.setup()
    render(
      <Red>
        <button type="button" onClick={alTocar}>
          <Suspense fallback={<span data-testid="cargando" />}>{efecto()}</Suspense>
          Guardar
        </button>
      </Red>,
    )

    // Que la carga (fallida) termine antes de mirar.
    await vi.waitFor(() => expect(screen.queryByTestId('cargando')).not.toBeInTheDocument())

    expect(screen.queryByText('Error de conexión')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(alTocar).toHaveBeenCalledTimes(1)
  })
})

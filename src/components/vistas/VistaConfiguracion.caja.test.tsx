/**
 * Las dos decisiones de caja que cambia sólo el admin, por sucursal (dueño, 29/12/2026): hasta cuántos días
 * atrás carga cobros el encargado, y si al cerrar una caja primero se cuenta y después se ve.
 */
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import VistaConfiguracion, { type VistaConfiguracionProps } from './VistaConfiguracion'

function montar(over: Record<string, unknown> = {}) {
  const onGuardarDiasAtrasCobro = vi.fn()
  const onGuardarContarAntesDeVer = vi.fn()
  const props = {
    montoMinimoActual: 0, cargando: false, guardando: false, impactoCargando: false, onMontoTipeado: vi.fn(), onGuardar: vi.fn(),
    comisionPctPreventista: 2, comisionPctOtros: 0, guardandoComisiones: false, onGuardarComisiones: vi.fn(), puedeEditarComisiones: true,
    diasAlertaVencimiento: 60, diasCriticoVencimiento: 15, guardandoAlertas: false, onGuardarAlertas: vi.fn(),
    mostrarSinStock: true, guardandoMostrarSinStock: false, onGuardarMostrarSinStock: vi.fn(),
    ventanaPrecioAnteriorHoras: 24, puedeEditarVentana: true, guardandoVentana: false, onGuardarVentana: vi.fn(),
    diasAtrasCobroEncargado: 3, puedeEditarDiasAtrasCobro: true, onGuardarDiasAtrasCobro,
    contarAntesDeVer: false, puedeEditarContarAntesDeVer: true, onGuardarContarAntesDeVer,
    ...over,
  }
  render(<VistaConfiguracion {...(props as unknown as VistaConfiguracionProps)} />)
  return { onGuardarDiasAtrasCobro, onGuardarContarAntesDeVer }
}
const dias = () => screen.getByLabelText('Días hacia atrás para cobrar') as HTMLInputElement
const contar = () => screen.getByRole('checkbox', { name: 'Al cerrar una caja, primero se cuenta y después se ve' })
const guardarDe = (campo: HTMLElement) => within(campo.closest('form') as HTMLElement).getByRole('button', { name: 'Guardar' })

describe('VistaConfiguracion — cobros de días anteriores del encargado', () => {
  it('muestra lo vigente (3) y el admin lo cambia', () => {
    const { onGuardarDiasAtrasCobro } = montar()
    expect(dias().value).toBe('3')
    expect(guardarDe(dias())).toBeDisabled()
    fireEvent.change(dias(), { target: { value: '5' } })
    fireEvent.click(guardarDe(dias()))
    expect(onGuardarDiasAtrasCobro).toHaveBeenCalledWith(5)
  })
  it('más de 30 no se guarda', () => {
    const { onGuardarDiasAtrasCobro } = montar()
    fireEvent.change(dias(), { target: { value: '31' } })
    expect(guardarDe(dias())).toBeDisabled()
    expect(onGuardarDiasAtrasCobro).not.toHaveBeenCalled()
  })
  it('el encargado lo ve y no lo cambia', () => {
    montar({ puedeEditarDiasAtrasCobro: false })
    expect(dias()).toBeDisabled()
    expect(guardarDe(dias())).toBeDisabled()
  })
})

describe('VistaConfiguracion — contar antes de ver', () => {
  it('el admin lo prende', () => {
    const { onGuardarContarAntesDeVer } = montar()
    expect(contar()).not.toBeChecked()
    fireEvent.click(contar())
    fireEvent.click(guardarDe(contar()))
    expect(onGuardarContarAntesDeVer).toHaveBeenCalledWith(true)
  })
  it('el encargado lo ve y no lo cambia', () => {
    montar({ contarAntesDeVer: true, puedeEditarContarAntesDeVer: false })
    expect(contar()).toBeChecked()
    expect(contar()).toBeDisabled()
  })
})

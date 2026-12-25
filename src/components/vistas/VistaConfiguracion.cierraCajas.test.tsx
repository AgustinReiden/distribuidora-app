/**
 * Desde qué día la sucursal cierra sus cajas: lo cambia el admin, vacío quita la fecha, y el encargado
 * la ve sin poder tocarla.
 */
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import VistaConfiguracion, { type VistaConfiguracionProps } from './VistaConfiguracion'

function montar(over: Partial<VistaConfiguracionProps> = {}) {
  const onGuardar = vi.fn()
  render(<VistaConfiguracion
    montoMinimoActual={0} cargando={false} guardando={false} impactoCargando={false} onMontoTipeado={vi.fn()} onGuardar={vi.fn()}
    comisionPctPreventista={2} comisionPctOtros={0} guardandoComisiones={false} onGuardarComisiones={vi.fn()} puedeEditarComisiones
    diasAlertaVencimiento={60} diasCriticoVencimiento={15} guardandoAlertas={false} onGuardarAlertas={vi.fn()}
    mostrarSinStock guardandoMostrarSinStock={false} onGuardarMostrarSinStock={vi.fn()}
    ventanaPrecioAnteriorHoras={24} puedeEditarVentana guardandoVentana={false} onGuardarVentana={vi.fn()}
    cierraCajasDesde="2027-01-04" puedeEditarCierraCajasDesde onGuardarCierraCajasDesde={onGuardar}
    {...over}
  />)
  return onGuardar
}
const campo = () => screen.getByLabelText('Desde qué día se cierran las cajas') as HTMLInputElement
const guardar = () => within(campo().closest('form') as HTMLElement).getByRole('button', { name: 'Guardar' })

describe('VistaConfiguracion — desde qué día se cierran las cajas', () => {
  it('muestra la vigente y sin cambios no deja guardar', () => {
    montar()
    expect(campo().value).toBe('2027-01-04')
    expect(screen.getByText('Vigente: desde el 04/01/2027')).toBeInTheDocument()
    expect(guardar()).toBeDisabled()
  })

  it('guarda la fecha nueva; vacía, avisa que la quita y manda null', () => {
    const onGuardar = montar()
    fireEvent.change(campo(), { target: { value: '2027-01-11' } })
    fireEvent.click(guardar())
    expect(onGuardar).toHaveBeenLastCalledWith('2027-01-11')
    fireEvent.change(campo(), { target: { value: '' } })
    expect(screen.getByText('Vas a quitar la fecha.')).toBeInTheDocument()
    fireEvent.click(guardar())
    expect(onGuardar).toHaveBeenLastCalledWith(null)
  })

  it('el encargado la ve y no la puede cambiar', () => {
    montar({ puedeEditarCierraCajasDesde: false })
    expect(campo()).toBeDisabled()
    expect(guardar()).toBeDisabled()
    expect(screen.getByText('Solo un admin puede cambiarla.')).toBeInTheDocument()
  })

  it('una sucursal sin fecha lo dice', () => {
    montar({ cierraCajasDesde: null })
    expect(campo().value).toBe('')
    expect(screen.getByText('Vigente: sin fecha')).toBeInTheDocument()
  })
})

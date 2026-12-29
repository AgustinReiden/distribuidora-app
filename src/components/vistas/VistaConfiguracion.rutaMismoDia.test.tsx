/**
 * Si la ruta que se arma sale el mismo día o al día siguiente: lo cambia el admin, para su sucursal, y el
 * encargado lo ve sin poder tocarlo.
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
    rutaSaleMismoDia={false} puedeEditarRutaSaleMismoDia onGuardarRutaSaleMismoDia={onGuardar}
    {...over}
  />)
  return onGuardar
}
const campo = () => screen.getByRole('checkbox', { name: 'La ruta se arma y sale el mismo día' })
const guardar = () => within(campo().closest('form') as HTMLElement).getByRole('button', { name: 'Guardar' })

describe('VistaConfiguracion — la ruta sale el mismo día', () => {
  it('muestra lo vigente y sin cambios no deja guardar', () => {
    montar()
    expect(campo()).not.toBeChecked()
    expect(screen.getByText('Vigente: «Armar ruta» propone el día siguiente')).toBeInTheDocument()
    expect(guardar()).toBeDisabled()
  })

  it('el admin lo prende y lo apaga', () => {
    const onGuardar = montar()
    fireEvent.click(campo())
    fireEvent.click(guardar())
    expect(onGuardar).toHaveBeenCalledTimes(1)
    expect(onGuardar).toHaveBeenLastCalledWith(true)
  })

  it('prendido, dice que propone hoy y se puede apagar', () => {
    const onGuardar = montar({ rutaSaleMismoDia: true })
    expect(screen.getByText('Vigente: «Armar ruta» propone hoy')).toBeInTheDocument()
    fireEvent.click(campo())
    fireEvent.click(guardar())
    expect(onGuardar).toHaveBeenLastCalledWith(false)
  })

  it('el encargado lo ve y no lo puede cambiar', () => {
    montar({ rutaSaleMismoDia: true, puedeEditarRutaSaleMismoDia: false })
    expect(campo()).toBeChecked()
    expect(campo()).toBeDisabled()
    expect(guardar()).toBeDisabled()
  })
})

/**
 * Pruebas de aceptación de la pantalla del chofer (paso 2): a quién se le enciende, desde Configuración.
 *
 * La prueba arranca con un chofer y se suma de a uno: el administrador marca quiénes la usan en su sucursal.
 * Son el pedido: no se cambian para que pasen.
 */
import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import VistaConfiguracion, { type VistaConfiguracionProps } from './VistaConfiguracion'

const nada = (): void => {}
function montar(puede = true, encendidos: string[] = ['ch-1']) {
  const guardar = vi.fn()
  const props = {
    montoMinimoActual: 0, cargando: false, guardando: false, impactoCargando: false, onMontoTipeado: nada, onGuardar: nada,
    comisionPctPreventista: 2, comisionPctOtros: 0, guardandoComisiones: false, onGuardarComisiones: nada, puedeEditarComisiones: puede,
    diasAlertaVencimiento: 60, diasCriticoVencimiento: 15, guardandoAlertas: false, onGuardarAlertas: nada,
    mostrarSinStock: true, guardandoMostrarSinStock: false, onGuardarMostrarSinStock: nada,
    ventanaPrecioAnteriorHoras: 24, puedeEditarVentana: puede, guardandoVentana: false, onGuardarVentana: nada,
    choferes: [{ id: 'ch-1', nombre: 'Raúl' }, { id: 'ch-2', nombre: 'Darío' }],
    choferesPantallaNueva: encendidos, puedeEditarPantallaNueva: puede, onGuardarPantallaNueva: guardar,
  } as unknown as VistaConfiguracionProps
  render(<VistaConfiguracion {...props} />)
  return guardar
}
const bloque = (): HTMLElement => screen.getByRole('group', { name: /Pantalla nueva del chofer/ })

describe('0 · A quién se le enciende', () => {
  it('0.21 el administrador ve quién la tiene y se la enciende a otro', async () => {
    const guardar = montar()
    expect(within(bloque()).getByRole('checkbox', { name: 'Raúl' })).toBeChecked()
    expect(within(bloque()).getByRole('checkbox', { name: 'Darío' })).not.toBeChecked()
    await userEvent.click(within(bloque()).getByRole('checkbox', { name: 'Darío' }))
    await userEvent.click(within(bloque()).getByRole('button', { name: 'Guardar' }))
    expect(guardar).toHaveBeenCalledWith(['ch-1', 'ch-2'])
  })

  it('0.22 se la puede apagar a todos', async () => {
    const guardar = montar()
    await userEvent.click(within(bloque()).getByRole('checkbox', { name: 'Raúl' }))
    await userEvent.click(within(bloque()).getByRole('button', { name: 'Guardar' }))
    expect(guardar).toHaveBeenCalledWith([])
  })

  it('0.23 el encargado lo ve y no lo puede cambiar', () => {
    montar(false)
    expect(within(bloque()).getByRole('checkbox', { name: 'Raúl' })).toBeDisabled()
    expect(within(bloque()).getByRole('button', { name: 'Guardar' })).toBeDisabled()
  })
})

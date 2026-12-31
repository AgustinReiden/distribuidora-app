/** Hasta qué día se carga una nota del proveedor del mes anterior se ve y se cambia en Configuración (sólo el admin). */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, within, fireEvent } from '@testing-library/react'
import VistaConfiguracion, { type VistaConfiguracionProps } from '../../components/vistas/VistaConfiguracion'

function props(over: Partial<VistaConfiguracionProps> = {}): VistaConfiguracionProps {
  return {
    montoMinimoActual: 0,
    cargando: false,
    guardando: false,
    impacto: undefined,
    impactoCargando: false,
    onMontoTipeado: vi.fn(),
    onGuardar: vi.fn(),
    nombreSucursal: 'Tucumán',
    comisionPctPreventista: 2,
    comisionPctOtros: 0,
    guardandoComisiones: false,
    onGuardarComisiones: vi.fn(),
    puedeEditarComisiones: true,
    diasAlertaVencimiento: 60,
    diasCriticoVencimiento: 15,
    guardandoAlertas: false,
    onGuardarAlertas: vi.fn(),
    mostrarSinStock: true,
    guardandoMostrarSinStock: false,
    onGuardarMostrarSinStock: vi.fn(),
    ventanaPrecioAnteriorHoras: 24,
    puedeEditarVentana: true,
    guardandoVentana: false,
    onGuardarVentana: vi.fn(),
    diasAtrasFechaPedido: 7,
    puedeEditarDiasAtrasFechaPedido: true,
    guardandoDiasAtrasFechaPedido: false,
    onGuardarDiasAtrasFechaPedido: vi.fn(),
    ...over,
  }
}

const abrir = (puedeEditar: boolean) => {
  const onGuardar = vi.fn()
  render(<VistaConfiguracion {...({ ...props(), diasNotaCompraMesAnterior: 3, puedeEditarDiasNotaCompraMesAnterior: puedeEditar, onGuardarDiasNotaCompraMesAnterior: onGuardar } as VistaConfiguracionProps)} />)
  const titulo = screen.queryByText(/Nota de crédito del proveedor del mes anterior/i)
  return { onGuardar, titulo, form: titulo?.closest('form') as HTMLFormElement }
}
describe('B · Configuración', () => {
  it('B-31 el admin ve 3, pone 5 y guarda; 31 no', () => {
    const { onGuardar, titulo, form } = abrir(true)
    expect(titulo).toBeInTheDocument()
    const campo = within(form).getByRole('textbox')
    expect(campo).toHaveValue('3')
    fireEvent.change(campo, { target: { value: '31' } }); fireEvent.submit(form)
    expect(onGuardar).not.toHaveBeenCalled()
    fireEvent.change(campo, { target: { value: '5' } }); fireEvent.submit(form)
    expect(onGuardar).toHaveBeenCalledWith(5)
  })
  it('B-32 el encargado lo ve y no lo puede cambiar', () => {
    const { titulo, form } = abrir(false)
    expect(titulo).toBeInTheDocument()
    expect(within(form).getByRole('textbox')).toBeDisabled()
  })
})

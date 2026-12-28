/**
 * ModalCombo (#1191): el form valida lo mismo que `guardar_combo` y lo muestra
 * antes de guardar; la vista previa calcula "sin combo" con el producto más caro
 * de cada lugar; y `onSave` recibe el `ComboFormInput` que espera la mutación.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ModalCombo from './ModalCombo'
import type { ComboAdmin, ComboFormInput } from '../../hooks/queries/useCombosQuery'
import type { ProductoDB } from '../../types'
import { ConflictoDeVersionError } from '../../utils/conflictoDeVersion'

// El combo de estas pruebas termina el 31/12/2026: sin el reloj fijo, el 1/1 ya nace vencido.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-16T15:00:00-03:00'))
})

afterEach(() => {
  vi.useRealTimers()
})

const PRODUCTOS = [
  { id: '1', nombre: 'Coca 2,25', precio: 1000, stock: 10, activo: true },
  { id: '2', nombre: 'Coca Zero 2,25', precio: 1200, stock: 10, activo: true },
  { id: '3', nombre: 'Fernet 750', precio: 5000, stock: 10, activo: true },
  { id: '4', nombre: 'Sprite Vieja', precio: 100, stock: 0, activo: false },
] as unknown as ProductoDB[]

/** Combo válido de base: 2× (Coca o Coca Zero) + 1× Fernet a $7.000. */
function comboBase(extra: Partial<ComboAdmin> = {}): ComboAdmin {
  return {
    id: '9',
    nombre: 'Combo Fernet',
    activo: true,
    fechaInicio: '2026-10-01',
    fechaFin: null,
    precio: 7000,
    combinaEscalas: false,
    prioridad: 0,
    topeCombos: null,
    productoAMoverId: null,
    componentes: [
      { cantidad: 2, sueltos: ['1', '2'], categorias: [] },
      { cantidad: 1, sueltos: ['3'], categorias: [] },
    ],
    ...extra,
  }
}

function renderModal(combo: ComboAdmin | null = comboBase(), onSave = vi.fn().mockResolvedValue(undefined)) {
  const onClose = vi.fn()
  render(<ModalCombo combo={combo} productos={PRODUCTOS} onSave={onSave} onClose={onClose} />)
  return { onSave, onClose }
}

const guardar = () => screen.getByRole('button', { name: /^(Actualizar|Crear combo)$/ })

async function reemplazar(label: string | RegExp, valor: string) {
  const input = screen.getByLabelText(label)
  await userEvent.clear(input)
  if (valor) await userEvent.type(input, valor)
}

async function guardarYVerError(mensaje: string | RegExp, onSave: ReturnType<typeof vi.fn>) {
  await userEvent.click(guardar())
  // Puede haber más de un aviso: el del formulario y, desde B20, el del campo («Las cantidades van
  // sin coma»). El del formulario tiene que estar.
  const alertas = await screen.findAllByRole('alert')
  expect(alertas.some(a => within(a).queryByText(mensaje) !== null)).toBe(true)
  expect(onSave).not.toHaveBeenCalled()
}

describe('ModalCombo · vista previa', () => {
  it('"sin combo" usa el producto más caro de cada lugar y muestra el descuento', () => {
    renderModal()
    // 2 × $1.200 (la Coca Zero, la más cara del lugar) + 1 × $5.000 = $7.400
    expect(screen.getByTestId('combo-sin-combo').textContent).toMatch(/Sin combo:\s*\$\s*7\.400,00/)
    // 1 − 7000/7400 = 5,4 %
    expect(screen.getByTestId('combo-descuento').textContent).toBe('Descuento: 5,4%')
    expect(screen.queryByTestId('combo-no-conviene')).not.toBeInTheDocument()
  })

  it('avisa que no conviene si el precio iguala o supera al "sin combo"', async () => {
    renderModal()
    await reemplazar('Precio del combo', '7400')
    expect(screen.getByTestId('combo-no-conviene')).toHaveTextContent(
      'Con este precio el combo no conviene: no se va a aplicar'
    )
    expect(screen.queryByTestId('combo-descuento')).not.toBeInTheDocument()

    await reemplazar('Precio del combo', '9000')
    expect(screen.getByTestId('combo-no-conviene')).toBeInTheDocument()

    await reemplazar('Precio del combo', '3700')
    expect(screen.queryByTestId('combo-no-conviene')).not.toBeInTheDocument()
    expect(screen.getByTestId('combo-descuento').textContent).toBe('Descuento: 50%')
  })

  it('se recalcula al cambiar la cantidad de un lugar', async () => {
    renderModal()
    await reemplazar('Cantidad (lugar 2)', '3')
    // 2 × 1.200 + 3 × 5.000 = 17.400
    expect(screen.getByTestId('combo-sin-combo').textContent).toMatch(/\$\s*17\.400,00/)
  })

  it('sin precio no muestra descuento ni advertencia', async () => {
    renderModal()
    await reemplazar('Precio del combo', '')
    expect(screen.queryByTestId('combo-descuento')).not.toBeInTheDocument()
    expect(screen.queryByTestId('combo-no-conviene')).not.toBeInTheDocument()
  })
})

describe('ModalCombo · alertas de margen y descuento (#1194)', () => {
  // Costos: Coca 600, Coca Zero 700, Fernet 3.500. Peor caso: 2 × 700 + 3.500 = 4.900.
  const CON_COSTOS = [
    { id: '1', nombre: 'Coca 2,25', precio: 1000, precio_sin_iva: 1000, costo_promedio: 600, stock: 10, activo: true },
    { id: '2', nombre: 'Coca Zero 2,25', precio: 1200, precio_sin_iva: 1200, costo_promedio: 700, stock: 10, activo: true },
    { id: '3', nombre: 'Fernet 750', precio: 5000, precio_sin_iva: 5000, costo_promedio: 3500, stock: 10, activo: true },
  ] as unknown as ProductoDB[]

  function renderConCostos(verCostos: boolean, onSave = vi.fn().mockResolvedValue(undefined)) {
    render(
      <ModalCombo
        combo={comboBase()}
        productos={CON_COSTOS}
        onSave={onSave}
        onClose={vi.fn()}
        umbrales={{ margenMinimoPct: 10, descuentoMaximoPct: 30 }}
        verCostos={verCostos}
      />,
    )
    return onSave
  }

  it('muestra el margen con el costo más alto de cada lugar', () => {
    renderConCostos(true)
    // (7.000 − 4.900) / 7.000 = 30 %
    expect(screen.getByTestId('combo-margen')).toHaveTextContent(/Margen: 30% \(costo \$\s*4\.900,00\)/)
    expect(screen.queryByTestId('combo-alerta-margen_bajo')).not.toBeInTheDocument()
  })

  it('avisa margen bajo, pero deja guardar igual (precio fijo con alerta)', async () => {
    const onSave = renderConCostos(true)
    await reemplazar('Precio del combo', '5200')
    expect(screen.getByTestId('combo-alerta-margen_bajo')).toHaveTextContent('Margen bajo: 5,8%, el tope es 10%')
    await userEvent.click(guardar())
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ precio: 5200 }))
  })

  it('avisa margen negativo y descuento alto', async () => {
    renderConCostos(true)
    await reemplazar('Precio del combo', '4000')
    expect(screen.getByTestId('combo-alerta-margen_negativo')).toBeInTheDocument()
    expect(screen.getByTestId('combo-alerta-descuento_alto')).toHaveTextContent('Descuento alto: 45,9%, el tope es 30%')
  })

  it('sin permiso para ver costos no hay margen', () => {
    renderConCostos(false)
    expect(screen.queryByTestId('combo-margen')).not.toBeInTheDocument()
  })
})

describe('ModalCombo · validación (las mismas reglas del server)', () => {
  it('exige nombre', async () => {
    const { onSave } = renderModal()
    await reemplazar('Nombre', '')
    await guardarYVerError('Poné un nombre para el combo', onSave)
  })

  it('exige un precio mayor a 0', async () => {
    const { onSave } = renderModal()
    await reemplazar('Precio del combo', '0')
    await guardarYVerError('El precio del combo tiene que ser mayor a $0', onSave)
  })

  it('exige precio cuando está vacío', async () => {
    const { onSave } = renderModal()
    await reemplazar('Precio del combo', '')
    await guardarYVerError('Poné el precio del combo (mayor a $0)', onSave)
  })

  it('admite hasta 2 decimales en el precio', async () => {
    const { onSave } = renderModal()
    await reemplazar('Precio del combo', '6999,999')
    await guardarYVerError('El precio admite hasta 2 decimales', onSave)
  })

  // #1560 y B20 (D17, cambió de regla): tipeado, el punto y la coma son decimales y los miles los
  // pone el campo («6500» se ve «6.500»); pegado, «6.500,50» se lee como se muestra la plata.
  it.each([
    ['6500', 'tipea', '6.500', 6500],
    ['6500,5', 'tipea', '6.500,5', 6500.5],
    ['6500.5', 'tipea', '6.500,5', 6500.5],
    ['6.500,50', 'pega', '6.500,50', 6500.5],
    ['$ 7.200', 'pega', '7.200', 7200],
  ])('el precio %j que se %s se ve %j y se lee %d', async (texto, como, visto, esperado) => {
    const { onSave } = renderModal()
    const campo = screen.getByLabelText('Precio del combo') as HTMLInputElement
    await userEvent.clear(campo)
    if (como === 'tipea') await userEvent.type(campo, texto)
    else { await userEvent.click(campo); await userEvent.paste(texto) }
    expect(campo.value).toBe(visto)
    await userEvent.click(guardar())
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ precio: esperado }))
  })

  it('un precio que no se entiende queda en rojo y no se guarda', async () => {
    const { onSave } = renderModal()
    const campo = screen.getByLabelText('Precio del combo')
    await userEvent.clear(campo)
    await userEvent.click(campo)
    await userEvent.paste('1,234,567')
    expect(campo).toHaveAttribute('aria-invalid', 'true')
    await userEvent.click(guardar())
    expect(onSave).not.toHaveBeenCalled()
  })

  it('la cantidad tipeada «1500» se ve «1.500»', async () => {
    renderModal()
    await reemplazar('Cantidad (lugar 1)', '1500')
    expect(screen.getByLabelText('Cantidad (lugar 1)')).toHaveValue('1.500')
  })

  it('el precio guardado con centavos se muestra con coma', () => {
    renderModal(comboBase({ precio: 6500.5 }))
    expect((screen.getByLabelText('Precio del combo') as HTMLInputElement).value).toBe('6.500,5')
  })

  it('exige fecha de inicio', async () => {
    const { onSave } = renderModal()
    fireEvent.change(screen.getByLabelText('Fecha inicio'), { target: { value: '' } })
    await guardarYVerError('Elegí la fecha de inicio', onSave)
  })

  it('la fecha de fin no puede ser anterior a la de inicio', async () => {
    const { onSave } = renderModal()
    fireEvent.change(screen.getByLabelText('Fecha fin (opcional)'), { target: { value: '2026-09-30' } })
    await guardarYVerError('La fecha de fin no puede ser anterior a la de inicio', onSave)
  })

  it('el tope tiene que ser un entero mayor a 0', async () => {
    const { onSave } = renderModal()
    await reemplazar('Tope de combos (opcional)', '0')
    await guardarYVerError('El tope de combos tiene que ser un entero mayor a 0', onSave)
    await reemplazar('Tope de combos (opcional)', '2,5')
    await userEvent.click(guardar())
    expect(await screen.findByText('El tope de combos tiene que ser un entero mayor a 0')).toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('exige al menos un lugar', async () => {
    const { onSave } = renderModal()
    await userEvent.click(screen.getByRole('button', { name: 'Quitar lugar 2' }))
    await userEvent.click(screen.getByRole('button', { name: 'Quitar lugar 1' }))
    await guardarYVerError('Agregá al menos un lugar al combo', onSave)
  })

  it('admite hasta 20 lugares', async () => {
    const lugares = Array.from({ length: 21 }, () => ({ cantidad: 1, sueltos: ['1'], categorias: [] }))
    const { onSave } = renderModal(comboBase({ componentes: lugares }))
    await guardarYVerError('Un combo admite hasta 20 lugares', onSave)
  })

  it('no deja agregar un lugar 21 desde el botón', () => {
    const lugares = Array.from({ length: 20 }, (_, i) => ({ cantidad: 1, sueltos: [String((i % 3) + 1)], categorias: [] }))
    renderModal(comboBase({ componentes: lugares }))
    expect(screen.getByRole('button', { name: /Agregar lugar/ })).toBeDisabled()
  })

  it.each([
    ['0', 'cantidad cero'],
    ['1001', 'cantidad mayor a 1000'],
    ['1,5', 'cantidad decimal'],
    ['', 'cantidad vacía'],
  ])('la cantidad de un lugar es un entero entre 1 y 1000 (%s: %s)', async (valor) => {
    const { onSave } = renderModal()
    await reemplazar('Cantidad (lugar 1)', valor)
    await guardarYVerError('La cantidad de cada lugar tiene que ser un entero entre 1 y 1000', onSave)
  })

  // H2 de la segunda lente: el tope y las cantidades son enteros, y se leen con `leerEntero`, el
  // mismo lector que pone el campo en rojo. Con `leerNumero`, «1,000» (la tecla del punto) era 1 y
  // «3,0» era 3, y el schema los dejaba pasar.
  it.each([
    ['Tope de combos (opcional)', '1.000'],
    ['Cantidad (lugar 1)', '3.0'],
  ])('%s tipeado «%s» queda en rojo y no se guarda como otro entero', async (campo, valor) => {
    const { onSave } = renderModal()
    await reemplazar(campo, valor)
    expect(screen.getByLabelText(campo)).toHaveAttribute('aria-invalid', 'true')
    await userEvent.click(guardar())
    expect(onSave).not.toHaveBeenCalled()
  })

  it('cada lugar necesita al menos un producto', async () => {
    const { onSave } = renderModal()
    await userEvent.click(screen.getByRole('button', { name: /Agregar lugar/ }))
    await guardarYVerError('Cada lugar necesita al menos un producto o una categoría', onSave)
  })

  it('un producto no puede repetirse en el combo', async () => {
    const { onSave } = renderModal(
      comboBase({
        componentes: [
          { cantidad: 1, sueltos: ['1'], categorias: [] },
          { cantidad: 1, sueltos: ['1', '3'], categorias: [] },
        ],
      })
    )
    await guardarYVerError('Un producto no puede estar dos veces en el combo', onSave)
  })

  it('suma al menos 2 unidades en total', async () => {
    const { onSave } = renderModal(comboBase({ componentes: [{ cantidad: 1, sueltos: ['1', '2'], categorias: [] }] }))
    await guardarYVerError('El combo tiene que sumar al menos 2 unidades en total', onSave)
  })

  it('el producto a mover tiene que ser uno del combo', async () => {
    // El 4 no está en ningún lugar: el combo se guardó así o se le quitó el producto.
    const { onSave } = renderModal(comboBase({ productoAMoverId: '4' }))
    await guardarYVerError('El producto a mover tiene que ser uno de los productos del combo', onSave)
  })

  it('junta todos los errores a la vez', async () => {
    const { onSave } = renderModal()
    await reemplazar('Nombre', '')
    await reemplazar('Precio del combo', '0')
    await userEvent.click(guardar())
    const alerta = await screen.findByRole('alert')
    expect(within(alerta).getByText('Poné un nombre para el combo')).toBeInTheDocument()
    expect(within(alerta).getByText('El precio del combo tiene que ser mayor a $0')).toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
  })
})

describe('ModalCombo · productos', () => {
  it('sólo ofrece productos activos y marca el inactivo ya elegido', async () => {
    renderModal(comboBase({ componentes: [{ cantidad: 2, sueltos: ['4'], categorias: [] }, { cantidad: 1, sueltos: ['3'], categorias: [] }] }))
    expect(screen.getByText('(inactivo)')).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('Buscar producto o categoría del lugar 2'), 'Sprite')
    expect(await screen.findByText('Sin resultados')).toBeInTheDocument()
  })

  it('agregar y quitar productos de un lugar', async () => {
    renderModal(comboBase({ componentes: [{ cantidad: 2, sueltos: ['1'], categorias: [] }, { cantidad: 1, sueltos: ['3'], categorias: [] }] }))
    await userEvent.type(screen.getByLabelText('Buscar producto o categoría del lugar 1'), 'zero')
    await userEvent.click(await screen.findByRole('checkbox', { name: /Coca Zero 2,25/ }))
    expect(screen.getByRole('button', { name: 'Quitar Coca Zero 2,25' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Quitar Coca Zero 2,25' }))
    expect(screen.queryByRole('button', { name: 'Quitar Coca Zero 2,25' })).not.toBeInTheDocument()
  })
})

describe('ModalCombo · guardado', () => {
  it('arma el ComboFormInput de un combo nuevo', async () => {
    const { onSave } = renderModal(null)

    await userEvent.type(screen.getByLabelText('Nombre'), '  Combo Fernet  ')
    await userEvent.type(screen.getByLabelText('Precio del combo'), '6500,50')
    fireEvent.change(screen.getByLabelText('Fecha inicio'), { target: { value: '2026-10-15' } })
    fireEvent.change(screen.getByLabelText('Fecha fin (opcional)'), { target: { value: '2026-12-31' } })

    // Lugar 1: 2 × (Coca o Coca Zero)
    await reemplazar('Cantidad (lugar 1)', '2')
    // Lista con casillas: se marcan los dos sin cerrar nada.
    await userEvent.type(screen.getByLabelText('Buscar producto o categoría del lugar 1'), 'Coca')
    await userEvent.click(await screen.findByRole('checkbox', { name: /^Coca 2,25/ }))
    await userEvent.click(screen.getByRole('checkbox', { name: /^Coca Zero 2,25/ }))

    // Lugar 2: 1 × Fernet
    await userEvent.click(screen.getByRole('button', { name: /Agregar lugar/ }))
    await userEvent.type(screen.getByLabelText('Buscar producto o categoría del lugar 2'), 'fernet')
    await userEvent.click(await screen.findByRole('checkbox', { name: /Fernet 750/ }))

    await userEvent.click(screen.getByLabelText('Se combina con escalas mayoristas'))
    await reemplazar('Tope de combos (opcional)', '40')
    await userEvent.selectOptions(screen.getByLabelText('Producto a mover (opcional)'), '3')

    await userEvent.click(screen.getByRole('button', { name: 'Crear combo' }))

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][0]).toEqual({
      nombre: 'Combo Fernet',
      precio: 6500.5,
      fechaInicio: '2026-10-15',
      fechaFin: '2026-12-31',
      activo: true,
      combinaEscalas: true,
      prioridad: 0,
      topeCombos: 40,
      productoAMoverId: '3',
      componentes: [
        { cantidad: 2, sueltos: ['1', '2'], categorias: [] },
        { cantidad: 1, sueltos: ['3'], categorias: [] },
      ],
      // Solo en su grupo: queda arriba de nadie.
      orden: [0],
      // Ningún otro combo en el orden: ninguna versión que comparar (1599-b8).
      versiones: {},
      // Ni otros combos en la lista (C4b v2).
      vistos: [],
    })
  })

  it('al editar conserva id y activo, y manda nulos para lo opcional vacío', async () => {
    const { onSave } = renderModal(comboBase({ activo: false }))
    await userEvent.click(screen.getByRole('button', { name: 'Actualizar' }))

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][0]).toEqual({
      id: '9',
      nombre: 'Combo Fernet',
      precio: 7000,
      fechaInicio: '2026-10-01',
      fechaFin: null,
      activo: false,
      combinaEscalas: false,
      prioridad: 0,
      topeCombos: null,
      productoAMoverId: null,
      componentes: [
        { cantidad: 2, sueltos: ['1', '2'], categorias: [] },
        { cantidad: 1, sueltos: ['3'], categorias: [] },
      ],
      // La versión que se abrió (1599-b8): este combo de prueba no la trae.
      updatedAtEsperado: null,
      vistos: [],
    })
  })

  it('al editar manda la versión con la que se abrió el combo, tal cual (1599-b8)', async () => {
    const { onSave } = renderModal(comboBase({ updatedAt: '2026-11-18T10:00:00.123456+00:00' }))
    await userEvent.click(screen.getByRole('button', { name: 'Actualizar' }))

    expect(onSave.mock.calls[0][0].updatedAtEsperado).toBe('2026-11-18T10:00:00.123456+00:00')
  })

  it('si otro lo cambió, muestra el aviso y no pierde lo tipeado (1599-b8)', async () => {
    const onSave = vi.fn().mockRejectedValue(new ConflictoDeVersionError(
      'Otro usuario cambió este combo mientras lo editabas: no se guardó nada. Volvé a abrirlo para ver cómo quedó. Lo que cargaste sigue en esta ventana: anotalo antes de cerrarla.',
      'combo_cambiado',
    ))
    const { onClose } = renderModal(comboBase({ updatedAt: '2026-11-18T10:00:00+00:00' }), onSave)
    await reemplazar('Nombre', 'Combo Fernet nuevo')
    await reemplazar('Precio del combo', '6800')
    await userEvent.click(guardar())

    expect(await screen.findByText(/Otro usuario cambió este combo mientras lo editabas/)).toBeInTheDocument()
    expect(screen.getByText(/Lo que cargaste sigue en esta ventana/)).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Nombre')).toHaveValue('Combo Fernet nuevo')
    expect(screen.getByLabelText('Precio del combo')).toHaveValue('6.800')
  })

  it('muestra el error del server y deja el modal abierto para corregir', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('Ya hay un combo con ese nombre'))
    const { onClose } = renderModal(comboBase(), onSave)
    await userEvent.click(guardar())
    expect(await screen.findByText('Ya hay un combo con ese nombre')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(guardar()).not.toBeDisabled()
  })
})

describe('ModalCombo · categorías (#1213)', () => {
  // Rubro Alpha con el subrubro "Alpha 1L"; Pindapoy aparte.
  const CATALOGO = [
    { id: '10', nombre: 'Alpha Durazno', precio: 1000, stock: 10, activo: true, categoria_id: 'A' },
    { id: '11', nombre: 'Alpha Multi', precio: 1100, stock: 10, activo: true, categoria_id: 'A', subcategoria_id: 'S' },
    { id: '12', nombre: 'Alpha Vieja', precio: 900, stock: 0, activo: false, categoria_id: 'A' },
    { id: '20', nombre: 'Pindapoy Naranja', precio: 1500, stock: 10, activo: true, categoria_id: 'P' },
  ] as unknown as ProductoDB[]
  const CATEGORIAS = [
    { id: 'A', nombre: 'Alpha Talk', sucursal_id: 1, parent_id: null, activa: true, created_at: '', updated_at: '' },
    { id: 'S', nombre: '1L', sucursal_id: 1, parent_id: 'A', activa: true, created_at: '', updated_at: '' },
    { id: 'P', nombre: 'Pindapoy', sucursal_id: 1, parent_id: null, activa: true, created_at: '', updated_at: '' },
  ]

  function renderCategorias(combo: ComboAdmin | null = null, onSave = vi.fn().mockResolvedValue(undefined)) {
    render(<ModalCombo combo={combo} productos={CATALOGO} categorias={CATEGORIAS} onSave={onSave} onClose={vi.fn()} />)
    return { onSave }
  }

  it('un lugar por categoría trae sus productos activos y el combo se guarda con la categoría', async () => {
    const { onSave } = renderCategorias()
    await userEvent.type(screen.getByLabelText('Nombre'), 'Alpha + Pinda')
    await userEvent.type(screen.getByLabelText('Precio del combo'), '2000')
    await userEvent.type(screen.getByLabelText('Buscar producto o categoría del lugar 1'), 'alpha')
    await userEvent.click(await screen.findByRole('checkbox', { name: /^Alpha Talk\s*2 productos/ }))
    expect(screen.getByText('Hoy entran 2 productos en este lugar.')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /Agregar lugar/ }))
    await userEvent.type(screen.getByLabelText('Buscar producto o categoría del lugar 2'), 'pinda')
    await userEvent.click(await screen.findByRole('checkbox', { name: /^Pindapoy\s*1 producto/ }))

    // Sin combo: el más caro de cada lugar, 1.100 + 1.500.
    expect(screen.getByTestId('combo-sin-combo').textContent).toMatch(/\$\s*2\.600,00/)

    await userEvent.click(screen.getByRole('button', { name: 'Crear combo' }))
    expect(onSave.mock.calls[0][0].componentes).toEqual([
      { cantidad: 1, sueltos: [], categorias: ['A'] },
      { cantidad: 1, sueltos: [], categorias: ['P'] },
    ])
  })

  it('el subrubro muestra su rubro y trae sólo lo suyo', async () => {
    renderCategorias()
    await userEvent.type(screen.getByLabelText('Buscar producto o categoría del lugar 1'), '1L')
    await userEvent.click(await screen.findByRole('checkbox', { name: /Alpha Talk › 1L\s*1 producto/ }))
    expect(screen.getByText('Hoy entran 1 producto en este lugar.')).toBeInTheDocument()
  })

  it('no deja guardar un producto que ya trae la categoría de otro lugar', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    renderCategorias(comboBase({
      componentes: [
        { cantidad: 1, sueltos: [], categorias: ['A'] },
        { cantidad: 1, sueltos: ['10'], categorias: [] },
      ],
    }), onSave)
    await guardarYVerError('«Alpha Durazno» queda en dos lugares del combo', onSave)
  })
})

describe('ModalCombo · compite con (#1213)', () => {
  const PRODS = [
    { id: '1', nombre: 'Manaos 3L', precio: 1000, stock: 10, activo: true },
    { id: '2', nombre: 'Pindapoy', precio: 1500, stock: 10, activo: true },
    { id: '3', nombre: 'Otra cosa', precio: 500, stock: 10, activo: true },
  ] as unknown as ProductoDB[]
  // Existente: 1 Manaos + 1 Pindapoy (2 unidades).
  const chico: ComboAdmin = {
    id: '50', nombre: 'Manaos + Pinda', activo: true, fechaInicio: '2026-10-01', fechaFin: null, precio: 2200,
    combinaEscalas: false, prioridad: 1, topeCombos: null, productoAMoverId: null,
    componentes: [{ cantidad: 1, sueltos: ['1'], categorias: [] }, { cantidad: 1, sueltos: ['2'], categorias: [] }],
  }
  const ajeno: ComboAdmin = { ...chico, id: '60', nombre: 'Ajeno', componentes: [
    { cantidad: 2, sueltos: ['3'], categorias: [] },
  ] }

  async function nuevoGrande(onSave: (input: ComboFormInput) => Promise<void>) {
    render(<ModalCombo combo={null} productos={PRODS} combos={[chico, ajeno]} onSave={onSave} onClose={vi.fn()} />)
    await userEvent.type(screen.getByLabelText('Nombre'), 'Grande')
    await userEvent.type(screen.getByLabelText('Precio del combo'), '3000')
    await reemplazar('Cantidad (lugar 1)', '2')
    await userEvent.type(screen.getByLabelText('Buscar producto o categoría del lugar 1'), 'manaos')
    await userEvent.click(await screen.findByRole('checkbox', { name: /Manaos 3L/ }))
    await userEvent.click(screen.getByRole('button', { name: /Agregar lugar/ }))
    await userEvent.type(screen.getByLabelText('Buscar producto o categoría del lugar 2'), 'pinda')
    await userEvent.click(await screen.findByRole('checkbox', { name: /Pindapoy/ }))
  }

  it('el combo que lleva más unidades queda arriba sin tocar nada, y no lista a los que no compiten', async () => {
    const onSave = vi.fn<(input: ComboFormInput) => Promise<void>>().mockResolvedValue(undefined)
    await nuevoGrande(onSave)
    const lista = within(screen.getByTestId('combo-compite-con')).getAllByRole('listitem')
    expect(lista.map(li => li.textContent)).toEqual([
      expect.stringContaining('Este combo'),
      expect.stringContaining('Manaos + Pinda'),
    ])
    expect(screen.queryByText('Ajeno')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Crear combo' }))
    expect(onSave.mock.calls[0][0].orden).toEqual([0, 50])
    // Con la versión de cada combo del orden que se reescribe (1599-b8).
    expect(onSave.mock.calls[0][0].versiones).toEqual({ 50: null })
    // Y los combos que tenía la lista (C4b v2).
    expect(onSave.mock.calls[0][0].vistos).toEqual([50, 60])
  })

  it('las flechas cambian el orden y avisan si el de abajo nunca se arma', async () => {
    const onSave = vi.fn<(input: ComboFormInput) => Promise<void>>().mockResolvedValue(undefined)
    await nuevoGrande(onSave)
    await userEvent.click(screen.getByRole('button', { name: 'Bajar este combo' }))
    const lista = within(screen.getByTestId('combo-compite-con')).getAllByRole('listitem')
    expect(lista[0].textContent).toContain('Manaos + Pinda')
    // 1 + 1 arriba de 2 + 1: el grande nunca se arma.
    expect(screen.getByTestId('combo-tapado')).toHaveTextContent('este combo nunca se va a armar')

    await userEvent.click(screen.getByRole('button', { name: 'Crear combo' }))
    expect(onSave.mock.calls[0][0].orden).toEqual([50, 0])
  })

  it('un combo que no comparte productos con nadie no muestra la sección', () => {
    render(<ModalCombo combo={ajeno} productos={PRODS} combos={[chico, ajeno]} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.queryByTestId('combo-compite-con')).not.toBeInTheDocument()
  })
})

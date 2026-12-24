import { describe, it, expect } from 'vitest'
import { buscarClientes, buscarProductos } from './buscarEntidades'

const PRODUCTOS = [
  { id: 1, nombre: 'Azúcar Ledesma 1KG', codigo: '7790150' },
  { id: 2, nombre: 'Manaos Cola 3L', codigo: 'MC3000' },
  { id: 3, nombre: 'Yerba suave 500 g', codigo: null },
  { id: 4, nombre: 'Fideos guiseros', codigo: '500' },
  { id: 5, nombre: 'Lima 2.25 L x 6', codigo: 'LI225' },
  { id: 6, nombre: 'Lima 2,5 L x 6', codigo: 'LI25' },
  { id: 7, nombre: 'Arroz 1 kg x 2', codigo: null },
  { id: 8, nombre: 'Arroz 500 g x 12', codigo: '7790225' },
]
const productos = (q: string) => buscarProductos(PRODUCTOS, q).map(p => p.id)

describe('buscarProductos', () => {
  it.each([
    ['Azúcar', [1]],
    ['azucar', [1]],
    ['ledesma azúcar', [1]],
    ['7790150', [1]],
    ['Manaos Cola', [2]],
    ['cola manaos', [2]],
    ['manaos 3l', [2]],
    ['MC3000', [2]],
    ['mc3000', [2]],
    ['cola ledesma', []],
    // El tamaño es el que se escribió, con punto o con coma: el de 2.25 no es el de 2.5.
    ['lima 2.5', [6]],
    ['lima 2,5', [6]],
    ['2.5 lima', [6]],
    ['lima 2.25', [5]],
    ['lima 2,25', [5]],
    ['arroz 12', [8]],
    // A medio escribir el tamaño, el producto no desaparece.
    ['lima 2,', [5, 6]],
    ['lima 2.', [5, 6]],
  ])('«%s»', (q, esperado) => {
    expect(productos(q)).toEqual(esperado)
  })

  it('el código exacto va primero, y después lo que coincide por el nombre', () => {
    expect(productos('500')).toEqual([4, 3, 8])
  })

  // En la compra, Enter agrega el primero.
  it('primero el del tamaño escrito, aunque otros tengan ese número adentro', () => {
    const nombres = (lista: string[], q: string) => buscarProductos(lista.map(nombre => ({ nombre })), q).map(p => p.nombre)
    const azucar = ['Azúcar Ledesma 10 kg', 'Azúcar Ledesma 1,5 kg', 'Azúcar Ledesma 5 kg x 10', 'Azúcar Ledesma 1 kg']
    expect(nombres(azucar, 'ledesma 1 kg')).toEqual([azucar[3], azucar[0], azucar[1], azucar[2]])
    expect(nombres(azucar, 'azucar 1 kg')[0]).toBe(azucar[3])
    const cola = ['Cola 1.5 L x 6', 'Cola 2.25 L x 1', 'Cola 2.1 L', 'Cola 1 L x 8']
    expect(nombres(cola, 'cola 1 l').slice(0, 2)).toEqual([cola[3], cola[1]])
  })

  it('la consulta vacía devuelve la lista tal cual', () => {
    expect(buscarProductos(PRODUCTOS, '   ')).toBe(PRODUCTOS)
  })
})

const CLIENTES = [
  { id: 1, nombre_fantasia: 'Kiosco El Sol', razon_social: 'Juan Pérez', direccion: 'San Martín 100', codigo: 12, cuit: '20-12345678-6', telefono: '381 444-5566' },
  { id: 2, nombre_fantasia: 'El Cañón', razon_social: null, direccion: 'San Martín 500', codigo: 340, cuit: null, telefono: '381 100-2030' },
  { id: 4, nombre_fantasia: 'Despensa Sur', razon_social: null, direccion: 'Mitre 8', codigo: 9, cuit: null, telefono: '03865 15 42-1234' },
  { id: 3, nombre_fantasia: 'Rotisería Norte', razon_social: null, direccion: 'Belgrano 12', codigo: 7, cuit: '00-30111222-0', telefono: null },
]
const clientes = (q: string) => buscarClientes(CLIENTES, q).map(c => c.id)

describe('buscarClientes', () => {
  it.each([
    ['Kiosco', [1]],
    ['canon', [2]],
    ['juan perez', [1]],
    ['perez juan', [1]],
    ['sol kiosco', [1]],
    ['rotiseria', [3]],
    ['12345678', [1]],
    ['20-12345678-6', [1]],
    ['20123456786', [1]],
    ['20 12345678 6', [1]],
    ['30111222', [3]],
    ['3814445566', [1]],
    ['381 444-5566', [1]],
    ['(381) 444 5566', [1]],
    // Como lo da WhatsApp o como se marca: con +54, 9, 0 y 15.
    ['+54 9 381 444-5566', [1]],
    ['+54 381 444-5566', [1]],
    ['0381 4445566', [1]],
    ['381 15 444-5566', [1]],
    ['0381 15 444-5566', [1]],
    ['+54 9 381 444-9999', []],
    // Guardado con el 0 y el 15, y escrito sin ellos.
    ['3865 421234', [4]],
    ['+54 9 3865 42-1234', [4]],
    // WhatsApp envuelve el número en marcas invisibles y usa un guion que no es el del teclado.
    ['\u202a+54 9 381 444\u20115566\u202c', [1]],
    ['zzqq', []],
  ])('«%s»', (q, esperado) => {
    expect(clientes(q)).toEqual(esperado)
  })

  it('con letras de por medio, el número no se busca en el teléfono ni en el CUIT', () => {
    expect(clientes('san martin 100')).toEqual([1])
  })

  it('el código exacto va primero', () => {
    expect(clientes('12')[0]).toBe(1)
    expect(clientes('7')[0]).toBe(3)
  })

  it('no repite al que coincide por dos lados', () => {
    expect(clientes('12').filter(id => id === 1)).toHaveLength(1)
  })
})

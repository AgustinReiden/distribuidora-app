/**
 * Las tablas de búsqueda de clientes de la auditoría (01-4 y 11-4), para probarlas TIPEANDO en cada
 * pantalla. Datos inventados.
 */
import type { ClienteDB } from '../types'

export const CLIENTES_BUSCADOR = [
  {
    id: '1', nombre_fantasia: 'Kiosco El Sol', razon_social: 'El Sol SRL', direccion: 'Belgrano 12',
    codigo: 12, cuit: '20-12345678-6', telefono: '381 444-5566', activo: true,
  },
  {
    id: '2', nombre_fantasia: 'El Cañón', razon_social: null, direccion: 'Mitre 400',
    codigo: 340, cuit: null, telefono: '381 100-2030', activo: true,
  },
  {
    id: '3', nombre_fantasia: 'Despensa La Esquina', razon_social: 'Juan Pérez', direccion: 'San Martín 100',
    codigo: 7, cuit: null, telefono: null, activo: true,
  },
] as unknown as ClienteDB[]

/** Lo que se escribe y el único cliente que tiene que quedar. */
export const TABLA_BUSCADOR_CLIENTES: Array<[string, string]> = [
  ['Kiosco', 'Kiosco El Sol'],
  ['12345678', 'Kiosco El Sol'],
  ['20-12345678-6', 'Kiosco El Sol'],
  ['20123456786', 'Kiosco El Sol'],
  ['381 444-5566', 'Kiosco El Sol'],
  ['3814445566', 'Kiosco El Sol'],
  ['Cañón', 'El Cañón'],
  ['canon', 'El Cañón'],
  ['Juan Pérez', 'Despensa La Esquina'],
  ['juan perez', 'Despensa La Esquina'],
  ['perez juan', 'Despensa La Esquina'],
  ['san martin', 'Despensa La Esquina'],
]

/** `n` clientes que coinciden todos con «Almacén», numerados de 01 a n. */
export const muchosClientes = (n: number): ClienteDB[] =>
  Array.from({ length: n }, (_, i) => ({
    id: String(100 + i),
    nombre_fantasia: `Almacén ${String(i + 1).padStart(2, '0')}`,
    direccion: `Calle ${i + 1}`,
    activo: true,
  })) as unknown as ClienteDB[]

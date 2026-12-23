/**
 * En qué datos se busca un cliente y en cuáles un producto: UNA definición, para el alta y la edición del
 * pedido, «Cambiar cliente», el cambio de producto, la compra, Clientes, Productos y «Marcar visita». Las
 * demás pantallas (cobros y entregas masivos, como factura, crear movimiento, promociones, stock bajo,
 * precios) todavía comparan por su cuenta.
 *
 * Cada pantalla tenía la suya y encontraban cosas distintas: «azucar» no traía «Azúcar», «cola manaos» no
 * traía «Manaos Cola» y un CUIT completo no aparecía nunca, porque lo tipeado iba sin guiones y se comparaba
 * con el guardado, que los tiene. Quien no encuentra al cliente o al producto lo carga de nuevo.
 *
 * Devuelven TODAS las coincidencias, las mejores primero, y sin repetir: el tope lo pone cada pantalla, que
 * así puede decir cuántas quedaron afuera. Una pantalla con orden propio (una tabla) usa el resultado como
 * conjunto. La consulta vacía devuelve la lista tal cual.
 */
import { filtrarOpciones, normalizarBusqueda } from './filtrarOpciones'

interface ProductoBuscable {
  nombre?: string | null
  codigo?: string | null
}

interface ClienteBuscable {
  nombre_fantasia?: string | null
  razon_social?: string | null
  direccion?: string | null
  codigo?: number | string | null
  cuit?: string | null
  telefono?: string | null
}

const soloDigitos = (texto: string | null | undefined): string => (texto ?? '').replace(/\D/g, '')

const sinRepetir = <T>(...grupos: T[][]): T[] => [...new Set(grupos.flat())]

/** Los tamaños se escriben con coma o con punto: «2,25» = «2.25», y «2,» mientras se lo escribe. */
const conPuntoDecimal = (texto: string | null | undefined): string =>
  normalizarBusqueda(texto).replace(/(\d),/g, '$1.')

const numeros = (texto: string): string[] => texto.match(/\d+(?:\.\d+)?/g) ?? []

/**
 * Por nombre y por código: el código exacto, lo que coincide por el nombre y después el resto. Por el nombre,
 * primero los que tienen el tamaño escrito y no uno que lo contiene: con «ledesma 1 kg», el de 1 kg antes que
 * el de 10 (en la compra, Enter agrega el primero).
 *
 * Cada palabra tiene que estar escrita así. `filtrarOpciones` además compara los dígitos pegados, que sirve
 * para un CUIT con guiones, pero en un producto «cola 2.5» traía el de 2.25 y «arroz 12» el «1 kg x 2».
 */
export function buscarProductos<P extends ProductoBuscable>(productos: P[], consulta: string): P[] {
  const q = conPuntoDecimal(consulta)
  if (!q) return productos
  const palabras = q.split(' ')
  const coinciden = productos.filter(p => {
    const texto = `${conPuntoDecimal(p.nombre)} ${conPuntoDecimal(p.codigo)}`
    return palabras.every(palabra => texto.includes(palabra))
  })
  const porNombre = filtrarOpciones(coinciden, q, p => [conPuntoDecimal(p.nombre)])
  const buscados = numeros(q)
  const delTamano = porNombre.filter(p => {
    const suyos = numeros(conPuntoDecimal(p.nombre))
    return buscados.every(n => suyos.includes(n))
  })
  return sinRepetir(
    coinciden.filter(p => conPuntoDecimal(p.codigo) === q),
    delTamano.filter(p => conPuntoDecimal(p.nombre).includes(q)),
    delTamano,
    porNombre,
    coinciden,
  )
}

/**
 * La característica y el número (10 cifras), que es como se guarda casi siempre, sacándole el +54, el 9, el
 * 0 y el 15 con que se pega o se marca. Null si lo escrito no es un teléfono completo.
 */
function telefonoSinPrefijos(digitos: string): string | null {
  const nacional = /^(?:54)?9?0?(\d{10}|\d{12})$/.exec(digitos)?.[1]
  if (!nacional) return null
  if (nacional.length === 10) return nacional
  const con15 = /^(\d{2,4})15(\d{6,8})$/.exec(nacional)
  return con15 && con15[1] + con15[2]
}

/** Un número copiado de WhatsApp viene entre marcas de dirección que no se ven y con guiones que no son el del teclado. */
const sinMarcasDePegado = (texto: string): string =>
  texto.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[\u2010-\u2015]/g, '-')

/**
 * Por nombre, razón social y dirección; y, si lo escrito son sólo números, también por código, CUIT y
 * teléfono, comparando dígitos con dígitos («381 444-5566» = «3814445566» = «+54 9 381 444-5566»).
 *
 * Con letras de por medio esos tres no cuentan: «San Martin 100» traería a todo San Martín que tenga un 100
 * en el teléfono.
 */
export function buscarClientes<C extends ClienteBuscable>(clientes: C[], consulta: string): C[] {
  const q = normalizarBusqueda(sinMarcasDePegado(consulta))
  if (!q) return clientes
  const digitos = /^[\d\s.()+-]+$/.test(q) ? soloDigitos(q) : ''
  const telefono = telefonoSinPrefijos(digitos)
  return sinRepetir(
    digitos ? clientes.filter(c => String(c.codigo ?? '') === digitos) : [],
    filtrarOpciones(clientes, q, c => [c.nombre_fantasia, c.razon_social]),
    filtrarOpciones(clientes, q, c => [c.nombre_fantasia, c.razon_social, c.direccion]),
    digitos
      ? clientes.filter(c => [String(c.codigo ?? ''), c.cuit, c.telefono].some(t => soloDigitos(t).includes(digitos)))
      : [],
    telefono
      ? clientes.filter(c => {
          const guardado = soloDigitos(c.telefono)
          return guardado.includes(telefono) || telefonoSinPrefijos(guardado) === telefono
        })
      : [],
  )
}

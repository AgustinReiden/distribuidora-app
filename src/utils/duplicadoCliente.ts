/**
 * Criterio de cliente duplicado. Se escribe UNA vez acá y lo consumen las dos
 * mitades del guard: el front (`createCliente`, `ClientesContainer`) y la RPC
 * `verificar_duplicado_cliente` de la migración, que lo duplica en SQL con un
 * bloque DO que fija los mismos casos. Si las dos se desincronizan, ese test
 * se pone rojo.
 *
 * ---------------------------------------------------------------------------
 * Por qué no alcanza con las coordenadas
 * ---------------------------------------------------------------------------
 * El detector anterior era por coordenadas EXACTAS: desde el commit 4f5a6ee
 * (2026-03-31) la tolerancia es 0.000002 grados, o sea ~0,2 m. Las coordenadas
 * de un alta salen de dos caminos que nunca dan el mismo punto —el autocomplete
 * de Google Places y el GPS del teléfono con reverse geocoding—, así que dos
 * altas de la MISMA puerta caen a metros de distancia y el guard no ve nada.
 * El caso testigo es el par 382/938 en prod: misma dirección formateada, a
 * 17,5 m.
 *
 * Subir la tolerancia a 10 o 22 m no es la respuesta: medido sobre los 587
 * clientes con coordenadas de la sucursal 1, hay 45 pares a menos de 5 m y 57 a
 * menos de 10, y entre 1,4 y 8,6 m hay comercios DISTINTOS de verdad (un kiosco
 * y una fiambrería a 1,4 m; una panadería y una rotisería a 2,2 m). Ahí no se
 * puede bloquear: se avisa.
 *
 * ---------------------------------------------------------------------------
 * Las dos reglas
 * ---------------------------------------------------------------------------
 * Un duplicado es un LUGAR cargado dos veces. Las dos reglas miran dónde está
 * el cliente, nunca cómo se llama.
 *
 * 1. DIRECCIÓN con altura → bloqueo duro. La clave normalizada del primer
 *    segmento de la dirección, aplicada sólo si tiene al menos un dígito. Sin
 *    exigir el dígito, los barrios sin numeración se bloquearían entre sí
 *    (170 clientes de la sucursal 2 comparten "b esperanza" y "b sagrado").
 *    Es la regla que ataja el 382/938.
 * 2. DISTANCIA real en metros (haversine, no un box en grados, que se deforma
 *    con la latitud). Menos de 1 m es "el mismo punto" → bloqueo duro. Entre 1
 *    y 30 m → aviso con confirmación explícita. Más de 30 → nada.
 *
 * Los bloqueos tienen prioridad sobre los avisos, y entre sí van en ese orden.
 *
 * Excepción (1596-b7, #1596): dos UNIDADES distintas de la misma puerta («Mitre
 * 450, Local 1» y «Mitre 450, Local 2») no chocan por dirección ni bloquean por
 * punto (Google les da el mismo): es un aviso. Hace falta que las dos digan su
 * unidad y que sea distinta; si una sola la dice, chocan (`otraUnidadMismaPuerta`).
 *
 * ---------------------------------------------------------------------------
 * Por qué NO hay una regla por nombre
 * ---------------------------------------------------------------------------
 * La hubo, de la mig 250 a la 260: igualdad normalizada → bloqueo, tokens de
 * uno contenidos en el otro → aviso. Se sacó porque en esta base el nombre no
 * distingue lugares. Medido sobre prod antes de sacarla: 375 de 730 clientes
 * tenían al menos un vecino de nombre solapado y 116 uno de nombre IDÉNTICO
 * —hay cuatro comercios distintos llamados "Cristian"—. La regla no marcaba
 * duplicados: marcaba homónimos, que en un padrón de comercios de barrio son
 * la norma y no la excepción.
 *
 * Un nombre repetido no es un duplicado; dos altas de la misma puerta sí. Si
 * alguna vez vuelve, que sea con evidencia de que separa los dos casos.
 */

import { haversineMeters } from './geo'

/** Menos de esto es "el mismo punto": bloqueo duro. */
export const DUPLICADO_BLOQUEO_METROS = 1

/** Hasta acá se avisa y se pide confirmación. Más lejos, nada. */
export const DUPLICADO_AVISO_METROS = 30

/** Metros por grado de latitud. Constante; la longitud depende de la latitud. */
const METROS_POR_GRADO_LAT = 111320

/**
 * Saca los acentos. Espejo de `f_unaccent` de la base para el alfabeto que
 * usamos (castellano): NFD separa la letra del diacrítico y el replace lo tira.
 */
export function sinAcentos(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '')
}

function normalizarSegmento(segmento: string): string {
  return sinAcentos(segmento)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Clave de dirección para el bloqueo duro: la calle y la altura.
 *
 * Toma el primer segmento de la dirección formateada de Google ("Pje. Vera y
 * Aragon 2551, T4002AFE San Miguel de Tucumán, Tucumán, Argentina" → "pje vera
 * y aragon 2551"), le saca acentos, pasa todo lo que no es alfanumérico a un
 * espacio y colapsa.
 *
 * Devuelve `null` si la clave no tiene ningún dígito: sin altura no identifica
 * una puerta, identifica un barrio entero.
 *
 * Espejo de `clave_direccion_cliente` (SQL), que está en un índice. La unidad
 * dentro de la puerta va aparte: `unidadDireccion`.
 */
export function claveDireccionConAltura(direccion: string | null | undefined): string | null {
  if (!direccion) return null
  const clave = normalizarSegmento(direccion.split(',')[0] ?? '')
  if (!clave || !/[0-9]/.test(clave)) return null
  return clave
}

/**
 * Las palabras que nombran una unidad dentro de una puerta, con su sinónimo de
 * base. Espejo de `unidad_direccion_cliente` (SQL).
 */
const PALABRAS_DE_UNIDAD = new Map<string, string>([
  ['local', 'local'], ['loc', 'local'], ['lc', 'local'],
  ['dpto', 'dpto'], ['depto', 'dpto'], ['dto', 'dpto'], ['departamento', 'dpto'],
  ['piso', 'piso'],
  ['of', 'of'], ['ofic', 'of'], ['oficina', 'of'],
  ['puesto', 'puesto'], ['galpon', 'galpon'], ['deposito', 'deposito'],
  ['box', 'box'], ['stand', 'stand'],
  ['uf', 'uf'], ['unidad', 'uf'],
  ['torre', 'torre'], ['block', 'block'], ['modulo', 'modulo'],
])

/** Lo que identifica a la unidad: un número (con una letra pegada) o una letra suelta. */
const IDENTIFICADOR_DE_UNIDAD = /^([0-9]+[a-z]?|[a-z])$/

/** Las palabras que dicen «número» antes del identificador («N°», «Nro.», «No.»). */
const PALABRAS_DE_NUMERO = new Set(['n', 'nro', 'no', 'num', 'numero'])

/** Entre una unidad y otra en lo que devuelve `unidadDireccion` («dpto b, piso 2»). */
const SEPARADOR_DE_UNIDADES = ', '

/**
 * La unidad dentro de la puerta, normalizada (1596-b7, #1596): lo que viene
 * después de la primera coma y dice «Local 2», «Dpto. B», «Piso 3», «PB»…
 *
 * - Los sinónimos van al mismo token: «Loc. 1» es «local 1», «Planta Baja» es
 *   «pb», «Unidad Funcional 3» es «uf 3». Los ceros de adelante no cuentan.
 * - Una palabra de unidad cuenta sólo con un identificador detrás (un número, o
 *   una letra suelta); «PB» y «planta baja» no lo necesitan. «Puesto Viejo»,
 *   «Planta Urbana» o «Unidad Turística» son localidades, no unidades.
 * - «N°», «Nº», «Nro.», «No.» y «#» antes del número se descartan, y una letra
 *   suelta después del número se le pega: «Dpto N° 3 B» es «dpto 3b».
 * - El orden no importa: las unidades salen ordenadas, sin repetir y separadas
 *   por coma («dpto b, piso 2»).
 *
 * Devuelve `null` si no hay ninguna. Espejo de `unidad_direccion_cliente` (SQL);
 * el fixture que corren los dos es `direccionCliente.espejo.json`.
 */
export function unidadDireccion(direccion: string | null | undefined): string | null {
  if (!direccion) return null
  const unidades = new Set<string>()
  for (const segmento of direccion.split(',').slice(1)) {
    const t = normalizarSegmento(segmento).split(' ').filter(Boolean)
    for (let i = 0; i < t.length; i++) {
      if (t[i] === 'pb') { unidades.add('pb'); continue }
      if (t[i] === 'planta' && t[i + 1] === 'baja') { unidades.add('pb'); i++; continue }
      const palabra = PALABRAS_DE_UNIDAD.get(t[i])
      if (!palabra) continue
      let salto = t[i] === 'unidad' && t[i + 1] === 'funcional' ? 2 : 1
      // «Local N° 2», «Nro. 2», «No. 2», «# 2»: el «número» no es el identificador.
      if (PALABRAS_DE_NUMERO.has(t[i + salto]) && /^[0-9]/.test(t[i + salto + 1] ?? '')) salto++
      let id = t[i + salto]
      if (id && IDENTIFICADOR_DE_UNIDAD.test(id)) {
        // «Dpto 3 B» es «dpto 3b», como «Dpto 3B».
        const letra = t[i + salto + 1]
        if (/^[0-9]+$/.test(id) && letra && /^[a-z]$/.test(letra) && letra !== 'y') {
          id += letra
          salto++
        }
        unidades.add(`${palabra} ${id.replace(/^0+(?=[0-9])/, '')}`)
        i += salto
      }
    }
  }
  return unidades.size ? [...unidades].sort().join(SEPARADOR_DE_UNIDADES) : null
}

/**
 * ¿Son dos unidades distintas de la misma puerta? (1596-b7, regla de la
 * coordinadora): la misma calle y altura, y LAS DOS con una unidad, distinta (y
 * ninguna contenida en la otra: «Local 1» y «Local 1, PB» son la misma puerta).
 * Entonces no chocan por dirección ni bloquean por estar en el mismo punto (el
 * punto de Google es el de la puerta): es un aviso. Si una sola tiene unidad, o
 * es la misma, chocan. Espejo de `_otra_unidad_misma_puerta` (SQL).
 */
export function otraUnidadMismaPuerta(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const clave = claveDireccionConAltura(a)
  if (!clave || clave !== claveDireccionConAltura(b)) return false
  const ua = unidadDireccion(a)
  const ub = unidadDireccion(b)
  if (ua == null || ub == null) return false
  // La misma unidad con más detalle («Local 1» y «Local 1, PB») es la misma puerta:
  // son otra unidad sólo si ninguna de las dos listas contiene a la otra.
  const la = ua.split(SEPARADOR_DE_UNIDADES)
  const lb = ub.split(SEPARADOR_DE_UNIDADES)
  const contiene = (x: string[], y: string[]) => y.every(u => x.includes(u))
  return !contiene(la, lb) && !contiene(lb, la)
}

/**
 * Semiejes en grados de un box que cubre `metros` alrededor de `lat`.
 *
 * Existe para poder seguir usando `idx_clientes_coordenadas` como prefiltro: se
 * calcula por eje, porque un grado de longitud mide menos cuanto más lejos del
 * ecuador (en Tucumán, ~89 km contra los 111 km de la latitud). El box es sólo
 * el prefiltro; la decisión la toma la distancia haversine.
 */
export function boxParaRadio(lat: number, metros: number): { dlat: number; dlng: number } {
  const dlat = metros / METROS_POR_GRADO_LAT
  // cos(lat) se va a 0 en los polos; el clamp evita un box infinito.
  const cos = Math.max(Math.cos((lat * Math.PI) / 180), 0.01)
  return { dlat, dlng: metros / (METROS_POR_GRADO_LAT * cos) }
}

export interface CandidatoDuplicado {
  id: string
  direccion?: string | null
  latitud?: number | null
  longitud?: number | null
  activo?: boolean
}

export interface EntradaDuplicado {
  direccion?: string | null
  latitud?: number | null
  longitud?: number | null
}

export type MotivoDuplicado = 'direccion' | 'punto' | 'distancia'

export interface VeredictoDuplicado {
  bloquea: boolean
  /** Pide confirmación explícita del usuario. Nunca junto con `bloquea`. */
  avisa: boolean
  motivo: MotivoDuplicado | null
  /** Metros al candidato, redondeado a un decimal. `null` si el motivo no es geográfico. */
  distancia_m: number | null
  candidato: CandidatoDuplicado | null
}

const SIN_HALLAZGO: VeredictoDuplicado = {
  bloquea: false,
  avisa: false,
  motivo: null,
  distancia_m: null,
  candidato: null,
}

function redondearMetros(m: number): number {
  return Math.round(m * 10) / 10
}

function distanciaA(entrada: EntradaDuplicado, c: CandidatoDuplicado): number | null {
  if (entrada.latitud == null || entrada.longitud == null) return null
  if (c.latitud == null || c.longitud == null) return null
  return haversineMeters(
    { lat: entrada.latitud, lng: entrada.longitud },
    { lat: c.latitud, lng: c.longitud },
  )
}

/**
 * El criterio completo. `candidatos` son clientes de la MISMA sucursal,
 * incluidos los inactivos (migs 199/200: si el de esa puerta está desactivado
 * lo que corresponde es reactivarlo, no clonarlo), y sin el que se está
 * editando.
 */
export function clasificarDuplicado(
  entrada: EntradaDuplicado,
  candidatos: CandidatoDuplicado[],
): VeredictoDuplicado {
  const clave = claveDireccionConAltura(entrada.direccion)

  // --- Bloqueo 1: misma dirección con altura ---------------------------
  // Salvo otra unidad de la misma puerta («Local 1» y «Local 2», 1596-b7).
  if (clave) {
    const porDireccion = candidatos.find(c =>
      claveDireccionConAltura(c.direccion) === clave && !otraUnidadMismaPuerta(entrada.direccion, c.direccion))
    if (porDireccion) {
      const d = distanciaA(entrada, porDireccion)
      return {
        bloquea: true,
        avisa: false,
        motivo: 'direccion',
        distancia_m: d == null ? null : redondearMetros(d),
        candidato: porDireccion,
      }
    }
  }

  // --- Candidatos con distancia, del más cercano al más lejano ---------
  const conDistancia = candidatos
    .map(c => ({ c, d: distanciaA(entrada, c) }))
    .filter((x): x is { c: CandidatoDuplicado; d: number } => x.d != null)
    .sort((a, b) => a.d - b.d)

  // --- Bloqueo 2: el mismo punto ---------------------------------------
  // Otra unidad de la misma puerta comparte el punto de Google: no bloquea, avisa
  // (1596-b7). Cualquier otro a menos de 1 m bloquea, aunque esté detrás de ella.
  const bloqueaPorPunto = conDistancia.find(x =>
    x.d < DUPLICADO_BLOQUEO_METROS && !otraUnidadMismaPuerta(entrada.direccion, x.c.direccion))
  if (bloqueaPorPunto) {
    return {
      bloquea: true,
      avisa: false,
      motivo: 'punto',
      distancia_m: redondearMetros(bloqueaPorPunto.d),
      candidato: bloqueaPorPunto.c,
    }
  }
  const mismoPunto = conDistancia[0]

  // --- Aviso: hay alguien cerca ----------------------------------------
  if (mismoPunto && mismoPunto.d <= DUPLICADO_AVISO_METROS) {
    return {
      bloquea: false,
      avisa: true,
      motivo: 'distancia',
      distancia_m: redondearMetros(mismoPunto.d),
      candidato: mismoPunto.c,
    }
  }

  return SIN_HALLAZGO
}

// ---------------------------------------------------------------------------
// El guard rige el alta y la mudanza, no cada edición
// ---------------------------------------------------------------------------

/**
 * Los tres campos que el criterio mira: dónde está el cliente. Todo lo demás
 * —el nombre incluido, desde la mig 260— es invisible para el veredicto.
 */
export interface IdentidadDuplicado {
  direccion?: string | null
  latitud?: number | null
  longitud?: number | null
}

/** Coordenada comparable: `undefined`, `null` y un número basura son lo mismo. */
function coordenada(v: number | string | null | undefined): number | null {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * ¿La edición cambia algo que el criterio pueda ver?
 *
 * El guard rige el ALTA y la MUDANZA, no cada edición. Un cliente que convive
 * con un vecino de nombre parecido ya convivía con él antes de que le tocaras
 * el preventista: preguntar de nuevo ahí no evita ningún duplicado. Es la misma
 * forma que la compra mínima (migs 204/205): la política se aplica al alta, no
 * retroactivamente. La regla 1 ya lo decía de sí misma en la mig 250 —"la clave
 * ya se repite en 19 grupos de la base, la regla rige el alta"—, pero sólo el
 * alta la respetaba.
 *
 * Y no era sólo ruido: medido sobre prod, 375 clientes tenían al menos un vecino
 * de nombre solapado —el aviso saltaba en CADA edición— y 133 caían en una regla
 * de bloqueo (116 por nombre idéntico, 20 por compartir puerta). Esos 133 no se
 * podían editar en absoluto: ni el teléfono, ni el horario, ni el preventista.
 *
 * Compara por lo que el criterio realmente mira —la clave de dirección con
 * altura y las coordenadas—, no por el texto crudo: escribir "CHICLANA 1895,"
 * donde decía "Chiclana 1895" no puede cambiar ningún veredicto. Una dirección
 * sin altura no entra al criterio, así que cambiarla por otra sin altura
 * tampoco cuenta. Renombrar al cliente tampoco: desde la mig 260 el nombre no
 * es parte del criterio.
 */
export function cambiaIdentidadDuplicado(
  antes: IdentidadDuplicado,
  despues: IdentidadDuplicado,
): boolean {
  return (
    claveDireccionConAltura(antes.direccion) !== claveDireccionConAltura(despues.direccion) ||
    // La unidad también es identidad (1596-b7): pasar de «Local 1» a «Local 2» puede chocar.
    unidadDireccion(antes.direccion) !== unidadDireccion(despues.direccion) ||
    coordenada(antes.latitud) !== coordenada(despues.latitud) ||
    coordenada(antes.longitud) !== coordenada(despues.longitud)
  )
}

// ---------------------------------------------------------------------------
// El veredicto tal como lo devuelve la RPC, y su texto
// ---------------------------------------------------------------------------

/**
 * Lo que devuelve `verificar_duplicado_cliente` (mig 250).
 *
 * `cliente_visible` viene en null cuando la RLS le tapa ese cliente al caller:
 * la RPC es SECURITY DEFINER y lo ve, pero decirle quién es sería filtrar por
 * la ventana lo que la policy tapa por la puerta (#543). En ese caso el mensaje
 * dice cuántos metros y nada más, y la RPC le avisa a administración.
 *
 * El aviso a administración no depende de `cliente_visible` sino de operar
 * (#1186, mig 379): sale cuando el preventista no puede operar al vecino
 * (`esClienteOperable`), aunque lo vea por historial o por reparto. O sea que
 * con `cliente_visible` lleno también puede haber salido el aviso.
 *
 * `aviso_admin` (#1189, mig 382) dice si ESTA llamada es de las que avisan a
 * administración: la misma condición con la que la RPC dispara el aviso. El
 * mensaje lo usa para decírselo al preventista también cuando ve al vecino.
 */
export interface VeredictoDuplicadoRPC {
  bloquea: boolean
  avisa: boolean
  /**
   * `'tope'` (#1816): quien no es admin pasó el tope de verificaciones por hora. Viene con
   * `bloquea` y su `mensaje`, sin distancia ni cliente: no se guarda.
   */
  motivo: MotivoDuplicado | 'tope' | null
  /** El texto del server para `motivo: 'tope'` (#1816). */
  mensaje?: string | null
  distancia_m: number | null
  cliente_visible: {
    id: number | string
    /**
     * `clientes.codigo`, que es el número que la app muestra y por el que
     * busca -- NO `id`, que es interno y no aparece en ninguna pantalla. Son
     * dos secuencias distintas: en los 730 clientes de prod no coinciden ni
     * una vez. Opcional porque una RPC anterior a la mig que lo agrega no lo
     * manda; ahí el mensaje va sin número (ver `mensajeDuplicado`).
     */
    codigo?: number | null
    nombre: string
    activo: boolean
  } | null
  /**
   * La RPC avisó (o, por la deduplicación de un día, ya había avisado) a
   * administración: el caller es preventista y no puede operar al vecino.
   * Opcional porque una RPC anterior a la mig 382 no lo manda; ahí vale false
   * y el mensaje queda como antes.
   */
  aviso_admin?: boolean
}

/**
 * "No hay nada que ver acá". Lo devuelve el caller que se ahorra la RPC porque
 * la edición no toca nada que el criterio mire (`cambiaIdentidadDuplicado`).
 */
export const SIN_DUPLICADO_RPC: VeredictoDuplicadoRPC = {
  bloquea: false,
  avisa: false,
  motivo: null,
  distancia_m: null,
  cliente_visible: null,
  aviso_admin: false,
}

export interface MensajeDuplicado {
  titulo: string
  mensaje: string
}

const SIN_IDENTIDAD =
  'No está en tu cartera, así que no podemos mostrarte cuál es. ' +
  'Ya le avisamos a administración para que lo revise.'

// El vecino se ve (historial o reparto) pero no es de su cartera: no lo puede
// operar, y la RPC ya avisó (#1189).
const AJENO_AVISADO =
  'No es de tu cartera: ya le avisamos a administración para que lo revise.'

/**
 * El texto que ve el usuario. Vive acá, con el criterio, y no adentro del modal:
 * el mismo veredicto lo muestran el modal (confirmación) y `createCliente`
 * (última línea de defensa), y tienen que decir lo mismo.
 */
export function mensajeDuplicado(v: VeredictoDuplicadoRPC): MensajeDuplicado {
  // #1816: pasado el tope de verificaciones por hora no hay vecino que mostrar: se dice eso.
  if (v.motivo === 'tope') {
    return {
      titulo: 'Llegaste al tope de verificaciones',
      mensaje: v.mensaje?.trim() ||
        'Llegaste al tope de verificaciones de clientes por hora. ' +
        'Probá de nuevo en un rato o pedile a administración que cargue el cliente.',
    }
  }
  const vecino = v.cliente_visible
  // El número es el CÓDIGO, nunca el id. El aviso decía "(#18)" de un cliente
  // que en la app figura como #10, y el buscador de clientes filtra por código:
  // el usuario buscaba ese número y encontraba otro comercio. Sin código —una
  // RPC vieja— va sin número: el nombre alcanza para buscarlo, un número que
  // lleva a otro cliente no.
  const nombre = vecino
    ? `"${vecino.nombre}"${vecino.codigo == null ? '' : ` (#${vecino.codigo})`}`
    : null
  const metros = v.distancia_m == null ? null : `${v.distancia_m.toString().replace('.', ',')} m`
  // Sin el campo (RPC vieja) vale false: el texto queda como antes.
  const ajeno = vecino != null && v.aviso_admin === true
  const avisado = ajeno ? ` ${AJENO_AVISADO}` : ''

  // Un cliente inactivo en esa puerta se reactiva, no se clona: es lo que
  // originó los 9 pedidos huérfanos de la mig 199.
  if (vecino && vecino.activo === false) {
    // Si no es de su cartera no lo puede reactivar: no se lo pedimos (#1189).
    if (ajeno) {
      return {
        titulo: 'Ese cliente ya existe, pero está inactivo',
        mensaje:
          `${nombre} ya está cargado en esta sucursal y está desactivado. ` +
          'No es de tu cartera, así que no podés reactivarlo: ' +
          'ya le avisamos a administración para que lo revise.',
      }
    }
    return {
      titulo: 'Ese cliente ya existe, pero está inactivo',
      mensaje:
        `${nombre} ya está cargado en esta sucursal y está desactivado. ` +
        'Activá "Ver inactivos" en el panel de clientes y reactivalo, así conserva su historial.',
    }
  }

  switch (v.motivo) {
    case 'direccion':
      return {
        titulo: 'Ya hay un cliente en esa dirección',
        mensaje: nombre
          ? `${nombre} está cargado en la misma dirección.${avisado} ` +
            // La unidad cuenta después de una coma, y en las dos fichas (1596-b7).
            'Si de verdad es otro comercio en la misma puerta, agregale el local a la dirección, ' +
            'después de una coma (por ejemplo "Berutti 399, Local 2"), y volvé a intentar. ' +
            'Si la ficha que ya existe no dice su local, cargáselo también.'
          : `Ya hay un cliente cargado en esa misma dirección. ${SIN_IDENTIDAD}`,
      }

    case 'punto':
      return {
        titulo: 'Ya hay un cliente en ese punto exacto',
        mensaje: nombre
          ? `${nombre} está a menos de un metro: es la misma puerta.${avisado}`
          : `Ya hay un cliente en ese punto exacto. ${SIN_IDENTIDAD}`,
      }

    case 'distancia':
      // A menos de 1 m el server bloquea por punto, salvo que sea otra unidad de la
      // misma puerta (1596-b7): un aviso a menos de 1 m es eso, y lo decimos así.
      if (v.distancia_m != null && v.distancia_m < DUPLICADO_BLOQUEO_METROS) {
        return {
          titulo: 'Hay otra unidad en la misma puerta',
          mensaje: nombre
            ? `${nombre} es otra unidad de la misma puerta (otro local, depto o piso).${avisado} ` +
              '¿Seguro que es otro comercio y querés crearlo igual?'
            : `Hay otra unidad de la misma puerta. ${SIN_IDENTIDAD} ` +
              '¿Seguro que es otro comercio y querés crearlo igual?',
        }
      }
      // A quien no ve al vecino la RPC no le da la distancia (#1799): manda el umbral fijo, y
      // el texto dice el radio, no un número que lo ubique.
      return {
        titulo: 'Hay un cliente muy cerca',
        mensaje: nombre
          ? `${nombre} está a ${metros}. Puede ser el mismo comercio cargado dos veces.${avisado} ` +
            '¿Seguro que es otro y querés crearlo igual?'
          : `Hay un cliente a menos de ${DUPLICADO_AVISO_METROS} m. ${SIN_IDENTIDAD} ` +
            '¿Seguro que es otro y querés crearlo igual?',
      }

    default:
      return { titulo: '', mensaje: '' }
  }
}

/**
 * El servidor del reparto, de mentira, para las pruebas de la pantalla del chofer.
 *
 * Contesta como las funciones de `migrations/NNN_chofer_1..5` (`mi_reparto`, `terminar_parada`,
 * `reparto_contacto`, `pedir_correccion_parada`): valida el envío como `_parada_leer`, una clave repetida
 * devuelve lo de la primera vez, y un cobro que no coincide con lo que el teléfono veía queda para revisar.
 * Guarda lo que recibió y la plata que entró, que es lo que las pruebas miran.
 *
 * La red también es de mentira: `senal` (hay o no hay), `perderRespuestas` (entra y no vuelve la
 * contestación) y `colgado` (no contesta nunca, como cuando se apaga el teléfono en el medio).
 */
export interface RenglonFalso {
  id: number
  nombre: string
  cantidad: number
  precio: number
  /** Es un regalo: uno cada tantas unidades de otro renglón. */
  regalo?: { de: number; cada: number }
}
export interface ClienteFalso {
  id: number
  nombre: string
  direccion: string
  aclaracion?: string
  telefono?: string
  ubicacion?: { lat: number; lng: number }
  horario?: string
}
export interface PedidoFalso {
  id: number
  cliente: ClienteFalso
  renglones: RenglonFalso[]
  fecha?: string
  pagado?: number
  tipo?: 'ZZ' | 'FC' | 'VB'
  nota?: string
  estado?: string
  /** Un canje: qué se retira y qué se deja. */
  canje?: { retira: string; retiraCantidad: number; deja: string; dejaCantidad: number }
}
export interface PagoFalso { id: number; pedidoId: number | null; clienteId: number; forma: string; monto: number; deLaOficina?: boolean }
interface ErrorFalso { code: string; message: string; details: string; hint: string }
interface Terminada {
  id: number; clave: string; contenido: string; envio: Envio; entrega: string
  cobro: Record<string, unknown>; anulada?: boolean
  correccion?: Record<string, unknown>
}
export interface Envio {
  pedido_id: number
  recorrido_id: number
  terminada_at: string
  resultado: 'entregado' | 'no_entregado'
  motivo?: string | null
  nota?: string | null
  no_entregado?: Array<{ pedido_item_id: number; cantidad: number; motivo: string }>
  cobro: { tipo: string; metodos?: Array<{ forma_pago: string; monto: number }>; referencia?: string | null; boletas?: number[] }
  visto: { boletas: Array<{ pedido_id: number; total: number; renglones: Array<{ id: number; cantidad: number }> }>; pagos: number[] }
}
export interface Llamada { fn: string; args: Record<string, unknown>; sucursal: string | null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SIN_RED: ErrorFalso = { code: '', message: 'TypeError: Failed to fetch', details: '', hint: '' }
const rechazo = (message: string, code = '22023', hint = ''): ErrorFalso => ({ code, message, details: '', hint })
const MOTIVOS = ['cerrado', 'sin_dinero', 'cliente_rechaza', 'ausente', 'direccion_incorrecta', 'clima', 'otro']

export class ServidorDelReparto {
  readonly HOJA = 77
  sucursal = 1
  fecha = '2027-01-04'
  /** Los choferes a los que un administrador les encendió la pantalla nueva. */
  encendidos = new Set<string>()
  chofer = 'chofer-1'
  margen = 70
  pedidos: PedidoFalso[] = []
  /** Boletas viejas del cliente que se pueden cobrar en la puerta. */
  viejas: Array<{ id: number; clienteId: number; fecha: string; debe: number }> = []
  pagos: PagoFalso[] = []
  terminadas: Terminada[] = []
  llamadas: Llamada[] = []
  contactos: number[] = []
  // --- la red
  senal = true
  colgado = false
  perderRespuestas = 0
  /** Lo que contesta la próxima vez que llega una parada de ese pedido. */
  rechazarParada = new Map<number, ErrorFalso[]>()
  private solicitudes = new Map<string, { contenido: string; respuesta: unknown }>()
  private proximo = 1000

  // ------------------------------------------------------------------ lo que miran las pruebas
  /** Los envíos que llegaron de verdad al servidor, en orden. */
  envios(fn = 'terminar_parada'): Llamada[] { return this.llamadas.filter(l => l.fn === fn) }
  parada(pedidoId: number): Envio | undefined { return this.terminadas.find(t => t.envio.pedido_id === pedidoId && !t.anulada)?.envio }
  /** Lo que entró por ese pedido, sumado: si algo se cobra dos veces, da el doble. */
  cobradoDe(clienteId: number): number { return this.pagos.filter(p => p.clienteId === clienteId && !p.deLaOficina).reduce((s, p) => s + p.monto, 0) }

  // ------------------------------------------------------------------ lo que hace la oficina
  /** Resuelve la corrección que pidió el chofer, como `resolver_correccion_parada`. */
  resolverCorreccion(pedidoId: number, aceptar: boolean, motivo = ''): void {
    const t = this.terminadas.find(x => x.envio.pedido_id === pedidoId && !x.anulada)!
    t.correccion = { ...t.correccion, estado: aceptar ? 'aceptada' : 'rechazada', resuelto_motivo: motivo || null }
    if (!aceptar) return
    const p = this.pedidos.find(x => x.id === pedidoId)!
    this.pagos = this.pagos.filter(g => g.pedidoId !== pedidoId || g.deLaOficina)
    if (t.correccion.motivo === 'no_era_esta') { t.anulada = true; return }
    t.envio = { ...t.envio, ...(t.correccion.propuesta as Envio), terminada_at: t.envio.terminada_at, visto: t.envio.visto, recorrido_id: this.HOJA }
    t.contenido = this.contenido(t.envio)
    const metodos = t.envio.cobro.metodos ?? []
    for (const m of metodos) this.pagos.push({ id: ++this.proximo, pedidoId, clienteId: p.cliente.id, forma: m.forma_pago, monto: m.monto })
    t.cobro = metodos.length ? { estado: 'cobrado', monto: metodos.reduce((s, m) => s + m.monto, 0), cobro_id: ++this.proximo } : { estado: t.envio.cobro.tipo }
  }
  /** Resuelve el cobro que quedó para revisar, como `resolver_cobro_para_revisar`. */
  resolverCobro(pedidoId: number, decision: 'aceptar' | 'descartar', motivo: string): void {
    const t = this.terminadas.find(x => x.envio.pedido_id === pedidoId && !x.anulada)!
    t.cobro = { ...t.cobro, estado: decision === 'aceptar' ? 'cobrado' : 'descartado', resuelto_motivo: motivo }
  }

  // ------------------------------------------------------------------ cuentas
  private contenido(e: Envio): string {
    return JSON.stringify([e.pedido_id, e.recorrido_id, e.resultado, e.motivo ?? null, e.no_entregado ?? [], e.cobro.tipo, e.cobro.metodos ?? []])
  }
  private queda(p: PedidoFalso, no: Envio['no_entregado'], r: RenglonFalso): number {
    const saca = (no ?? []).filter(n => n.pedido_item_id === r.id).reduce((s, n) => s + n.cantidad, 0)
    if (!r.regalo) return r.cantidad - saca
    const base = p.renglones.find(x => x.id === r.regalo!.de)!
    return Math.min(r.cantidad - saca, Math.floor(this.queda(p, no, base) / r.regalo.cada))
  }
  total(p: PedidoFalso): number {
    const no = this.parada(p.id)?.no_entregado
    return p.renglones.reduce((s, r) => s + this.queda(p, no, r) * r.precio, 0)
  }
  private pagadoDe(p: PedidoFalso): number {
    return (p.pagado ?? 0) + this.pagos.filter(g => g.pedidoId === p.id).reduce((s, g) => s + g.monto, 0)
  }
  private visto(p: PedidoFalso): Envio['visto'] {
    return {
      boletas: [
        { pedido_id: p.id, total: p.renglones.reduce((s, r) => s + r.cantidad * r.precio, 0), renglones: p.renglones.map(r => ({ id: r.id, cantidad: r.cantidad })) },
        ...this.viejas.filter(v => v.clienteId === p.cliente.id).map(v => ({ pedido_id: v.id, total: v.debe, renglones: [] })),
      ],
      pagos: this.pagos.filter(g => g.clienteId === p.cliente.id).map(g => g.id),
    }
  }

  // ------------------------------------------------------------------ mi_reparto
  private miReparto(): unknown {
    return {
      fecha: this.fecha,
      pantalla_nueva: this.encendidos.has(this.chofer),
      margen_redondeo: this.margen,
      paradas: this.pedidos.map((p, i) => {
        const t = this.terminadas.find(x => x.envio.pedido_id === p.id && !x.anulada)
        return {
          pedido_id: p.id, recorrido_id: this.HOJA, orden: i + 1,
          estado_entrega: t ? t.envio.resultado : 'pendiente',
          cliente_id: p.cliente.id, cliente_nombre: p.cliente.nombre,
          estado: p.estado ?? (t ? (t.envio.resultado === 'entregado' ? 'entregado' : 'pendiente') : 'asignado'),
          cobrables: [
            ...this.viejas.filter(v => v.clienteId === p.cliente.id).map(v => ({ pedido_id: v.id, fecha: v.fecha, debe: v.debe })),
            ...(p.tipo === 'VB' || this.total(p) <= this.pagadoDe(p) ? [] : [{ pedido_id: p.id, fecha: p.fecha ?? this.fecha, debe: this.total(p) - this.pagadoDe(p) }]),
          ],
          visto: this.visto(p),
          detalle: {
            direccion: p.cliente.direccion, aclaracion: p.cliente.aclaracion ?? null, telefono: p.cliente.telefono ?? null,
            latitud: p.cliente.ubicacion?.lat ?? null, longitud: p.cliente.ubicacion?.lng ?? null, horario: p.cliente.horario ?? null,
            nota: p.nota ?? null, canal: p.canje ? 'cambio' : 'app', tipo_factura: p.tipo ?? 'ZZ',
            total: this.total(p), pagado: this.pagadoDe(p),
            renglones: p.renglones.map(r => ({
              id: r.id, producto: r.nombre, cantidad: r.cantidad, precio: r.precio, regalo: !!r.regalo, con_promo: !!r.regalo || p.renglones.some(x => x.regalo?.de === r.id),
            })),
            canje: p.canje ? { retira: p.canje.retira, retira_cantidad: p.canje.retiraCantidad, deja: p.canje.deja, deja_cantidad: p.canje.dejaCantidad, observaciones: null } : null,
          },
          parada_id: t?.id ?? null, resultado: t?.envio.resultado ?? null, entrega: t?.entrega ?? null, cobro: t?.cobro ?? null,
          cargado: t ? { motivo: t.envio.motivo ?? null, nota: t.envio.nota ?? null, no_entregado: t.envio.no_entregado ?? [], cobro: t.envio.cobro, renglones: this.visto(p).boletas[0].renglones } : null,
          correccion: t?.correccion ?? null,
        }
      }),
    }
  }

  // ------------------------------------------------------------------ terminar_parada
  private leer(e: Envio): ErrorFalso | null {
    const p = this.pedidos.find(x => x.id === Number(e?.pedido_id))
    if (!p) return rechazo(`El pedido #${e?.pedido_id} no está en tu reparto`, '42501')
    if (Number(e.recorrido_id) !== this.HOJA || !e.terminada_at || Number.isNaN(Date.parse(e.terminada_at))) return rechazo('La parada no dice de qué hoja de ruta es o a qué hora se terminó')
    if (!['entregado', 'no_entregado'].includes(e.resultado)) return rechazo('La parada no dice si se entregó')
    if (e.resultado === 'no_entregado') {
      if (!MOTIVOS.includes(String(e.motivo))) return rechazo('Falta por qué no se pudo entregar')
      if (e.motivo === 'otro' && (e.nota ?? '').trim().length < 3) return rechazo('Si el motivo es «otro» hay que escribir qué pasó')
      if (e.no_entregado?.length) return rechazo('Si no se entregó nada, no se marca renglón por renglón')
    }
    for (const n of e.no_entregado ?? []) {
      const r = p.renglones.find(x => x.id === Number(n.pedido_item_id))
      if (!r || !(n.cantidad > 0) || !['rechazo', 'roto', 'vencido', 'falto'].includes(n.motivo)) return rechazo('Cada renglón que no se entregó lleva cuántos (más de 0) y por qué: rechazo, roto, vencido o faltó')
      if (n.cantidad > r.cantidad) return rechazo('No se puede dejar de entregar más de lo que llevaba')
    }
    const c = e.cobro
    if (!c || !['pago', 'queda_debiendo', 'en_hoja', 'nada'].includes(c.tipo)) return rechazo('La parada no dice cómo quedó el cobro')
    if (c.tipo === 'pago') {
      if (!c.metodos?.length || c.metodos.some(m => !(m.monto > 0) || !['efectivo', 'transferencia', 'cheque', 'tarjeta'].includes(m.forma_pago))) return rechazo('Los montos del cobro no se entienden')
      if (c.metodos.filter(m => m.forma_pago === 'transferencia').length > 1) return rechazo('Una sola transferencia por cobro')
    } else if (c.metodos?.length) return rechazo('La parada trae plata y dice que no se cobró')
    if (!e.visto || JSON.stringify(e.visto.boletas?.map(b => b.pedido_id)).includes(String(p.id)) === false || !Array.isArray(e.visto.pagos)) {
      return rechazo('La parada no dice qué estaba viendo el teléfono: actualizá la hoja de ruta')
    }
    return null
  }

  private terminar(args: Record<string, unknown>): { data: unknown; error: ErrorFalso | null } {
    const e = args.p_parada as Envio
    const clave = String(args.p_client_request_id ?? '')
    if (!UUID.test(clave)) return { data: null, error: rechazo('Falta la clave del envío') }
    const aviso = this.rechazarParada.get(Number(e?.pedido_id))?.shift()
    if (aviso) return { data: null, error: aviso }
    const mal = this.leer(e)
    if (mal) return { data: null, error: mal }
    const contenido = this.contenido(e)
    const previa = this.solicitudes.get(clave)
    if (previa) {
      return previa.contenido === contenido
        ? { data: { ...(previa.respuesta as object), idempotent_replay: true }, error: null }
        : { data: null, error: rechazo('Esa clave ya se usó con otro contenido') }
    }
    const ya = this.terminadas.find(t => t.envio.pedido_id === e.pedido_id && !t.anulada)
    if (ya) {
      if (ya.contenido === contenido) return { data: { parada_id: ya.id, resultado: e.resultado, entrega: ya.entrega, cobro: ya.cobro, ya_terminada: true }, error: null }
      return { data: null, error: rechazo('Esta parada ya se terminó con otros datos: para cambiarla pedí una corrección.', 'P0001', 'parada_terminada') }
    }
    const p = this.pedidos.find(x => x.id === e.pedido_id)!
    const nuevos = this.pagos.filter(g => g.clienteId === p.cliente.id && !e.visto.pagos.includes(g.id))
    const monto = (e.cobro.metodos ?? []).reduce((s, m) => s + m.monto, 0)
    let cobro: Record<string, unknown> = { estado: e.cobro.tipo }
    if (e.cobro.tipo === 'pago') {
      if (nuevos.length) cobro = { estado: 'para_revisar', monto, revisar_id: ++this.proximo, motivos: ['ya_cobrado'] }
      else {
        cobro = { estado: 'cobrado', monto, cobro_id: ++this.proximo }
        for (const m of e.cobro.metodos!) this.pagos.push({ id: ++this.proximo, pedidoId: p.id, clienteId: p.cliente.id, forma: m.forma_pago, monto: m.monto })
      }
    }
    const t: Terminada = { id: ++this.proximo, clave, contenido, envio: structuredClone(e), entrega: p.estado === 'cancelado' ? 'sin_aplicar' : 'aplicada', cobro }
    this.terminadas.push(t)
    const respuesta = { parada_id: t.id, pedido_id: p.id, resultado: e.resultado, dia: this.fecha, entrega: t.entrega, entrega_motivo: t.entrega === 'sin_aplicar' ? 'cancelado' : null, total: this.total(p), debe: Math.max(this.total(p) - this.pagadoDe(p), 0), pago_de_mas: 0, cobro }
    this.solicitudes.set(clave, { contenido, respuesta })
    return { data: respuesta, error: null }
  }

  // ------------------------------------------------------------------ pedir_correccion_parada
  private corregir(args: Record<string, unknown>): { data: unknown; error: ErrorFalso | null } {
    const clave = String(args.p_client_request_id ?? '')
    if (!UUID.test(clave)) return { data: null, error: rechazo('Falta la clave del envío') }
    const t = this.terminadas.find(x => x.id === Number(args.p_parada_id))
    if (!t) return { data: null, error: rechazo('Parada no encontrada', 'P0002') }
    if (t.anulada) return { data: null, error: rechazo('Esta parada ya se deshizo: terminala de nuevo', 'P0001', 'parada_anulada') }
    const motivo = String(args.p_motivo)
    if (!['plata', 'mercaderia', 'no_se_entrego', 'si_se_entrego', 'no_era_esta', 'otra'].includes(motivo)) return { data: null, error: rechazo('Falta qué hay que corregir') }
    if (motivo === 'otra' && String(args.p_nota ?? '').trim().length < 3) return { data: null, error: rechazo('Escribí qué hay que corregir') }
    const q = args.p_propuesta as Envio | null
    if (motivo !== 'no_era_esta') {
      if (!q) return { data: null, error: rechazo('Falta la parada') }
      const propuesta = { ...q, recorrido_id: this.HOJA, terminada_at: t.envio.terminada_at, visto: t.envio.visto }
      const mal = this.leer(propuesta)
      if (mal) return { data: null, error: mal }
      if ((motivo === 'no_se_entrego' && q.resultado !== 'no_entregado') || (motivo === 'si_se_entrego' && q.resultado !== 'entregado')) return { data: null, error: rechazo('La corrección no dice lo mismo que su motivo') }
      if (motivo !== 'otra' && this.contenido(propuesta) === t.contenido) return { data: null, error: rechazo('La corrección es igual a lo que ya está cargado') }
    }
    const previa = this.solicitudes.get(clave)
    if (previa) return { data: { ...(previa.respuesta as object), idempotent_replay: true }, error: null }
    t.correccion = { id: ++this.proximo, estado: 'pendiente', motivo, nota: args.p_nota ?? null, propuesta: q ?? null, resuelto_motivo: null }
    const respuesta = { correccion_id: t.correccion.id, estado: 'pendiente', mueve_plata: motivo === 'plata' }
    this.solicitudes.set(clave, { contenido: '', respuesta })
    return { data: respuesta, error: null }
  }

  // ------------------------------------------------------------------ la puerta de entrada
  atender(fn: string, args: Record<string, unknown> = {}, sucursal: string | null = null): Promise<{ data: unknown; error: ErrorFalso | null }> {
    if (this.colgado) return new Promise(() => {})
    if (!this.senal) return Promise.resolve({ data: null, error: SIN_RED })
    this.llamadas.push({ fn, args: structuredClone(args), sucursal })
    let r: { data: unknown; error: ErrorFalso | null }
    switch (fn) {
      case 'mi_reparto': r = { data: this.miReparto(), error: null }; break
      case 'terminar_parada': r = this.terminar(args); break
      case 'pedir_correccion_parada': r = this.corregir(args); break
      case 'reparto_contacto': this.contactos.push(Number(args.p_sin_mandar)); r = { data: { success: true }, error: null }; break
      case 'completar_cambio_de_parada': {
        const p = this.pedidos.find(x => x.id === Number(args.p_pedido_id))
        if (p) p.estado = 'entregado'
        r = { data: 1, error: null }; break
      }
      default: r = { data: null, error: null }
    }
    if (this.perderRespuestas > 0 && ['terminar_parada', 'pedir_correccion_parada'].includes(fn)) {
      this.perderRespuestas -= 1
      return Promise.resolve({ data: null, error: SIN_RED })
    }
    return Promise.resolve(structuredClone(r))
  }

  /** `supabase.rpc(...)`: se puede esperar, y además acepta `.abortSignal()` y `.setHeader()`. */
  rpc = (fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: ErrorFalso | null }> & { abortSignal: (s: AbortSignal) => unknown; setHeader: (n: string, v: string) => unknown } => {
    let sucursal: string | null = null
    let pedido: Promise<{ data: unknown; error: ErrorFalso | null }> | null = null
    const builder = {
      abortSignal: () => builder,
      setHeader: (n: string, v: string) => { if (n === 'X-Sucursal-ID') sucursal = v; return builder },
      then: (ok?: never, mal?: never) => (pedido ??= this.atender(fn, args, sucursal)).then(ok, mal),
    }
    return builder as never
  }

  /** `supabase.from('recorridos')`: la ruta como la lee la pantalla de hoy. */
  from = (tabla: string): unknown => {
    const ruta = {
      id: this.HOJA, polylines: null, fecha: this.fecha,
      recorrido_pedidos: this.pedidos.map((p, i) => ({
        orden_entrega: i + 1, estado_entrega: 'pendiente', hora_entrega: null,
        pedido: {
          id: String(p.id), total: this.total(p), monto_pagado: this.pagadoDe(p), estado: 'asignado', estado_pago: 'pendiente', tipo_factura: p.tipo ?? 'ZZ', canal: 'app', notas: p.nota ?? null,
          cliente: { id: String(p.cliente.id), nombre_fantasia: p.cliente.nombre, direccion: p.cliente.direccion, telefono: p.cliente.telefono ?? null, latitud: p.cliente.ubicacion?.lat ?? null, longitud: p.cliente.ubicacion?.lng ?? null },
          items: p.renglones.map(r => ({ id: String(r.id), cantidad: r.cantidad, precio_unitario: r.precio, es_bonificacion: !!r.regalo, producto: { id: String(r.id), nombre: r.nombre } })),
          cambio: null,
        },
      })),
    }
    const contesta = (): Promise<unknown> => (this.colgado ? new Promise(() => {}) : Promise.resolve(
      this.senal ? { data: tabla === 'recorridos' ? ruta : null, error: null } : { data: null, error: SIN_RED }))
    const cadena: Record<string, unknown> = {
      then: (ok: never, mal: never) => contesta().then(ok, mal),
      maybeSingle: contesta, single: contesta,
    }
    for (const m of ['select', 'eq', 'in', 'is', 'or', 'order', 'limit', 'gte', 'lte', 'neq', 'not', 'range', 'abortSignal']) cadena[m] = () => cadena
    return cadena
  }
}

// -------------------------------------------------------------------- la ruta del dibujo (clientes y montos inventados)
const c = (id: number, nombre: string, direccion: string, horario: string, extra: Partial<ClienteFalso> = {}): ClienteFalso =>
  ({ id, nombre, direccion, horario, telefono: '3815550100', ubicacion: { lat: -26.8 - id / 1000, lng: -65.2 }, ...extra })
/** Kiosco Rosa: $ 54.000 en dos productos. */
export const ROSA: PedidoFalso = { id: 401, cliente: c(1, 'Kiosco Rosa', 'Mitre 732', '8 a 13 y 17 a 21', { aclaracion: 'Portón verde, tocar timbre' }), renglones: [{ id: 4011, nombre: 'Cola 2,25 L', cantidad: 4, precio: 9000 }, { id: 4012, nombre: 'Agua 1,5 L', cantidad: 3, precio: 6000 }] }
/** Rotisería El Fogón: $ 55.000. */
export const FOGON: PedidoFalso = { id: 402, cliente: c(2, 'Rotisería El Fogón', 'Lavalle 1540', '11 a 15'), renglones: [{ id: 4021, nombre: 'Cola 2,25 L', cantidad: 5, precio: 9000 }, { id: 4022, nombre: 'Soda 2 L', cantidad: 2, precio: 5000 }] }
/** Almacén Nora: $ 57.000, con nota. */
export const NORA: PedidoFalso = { id: 403, cliente: c(3, 'Almacén Nora', 'Las Piedras 2205', '8 a 20'), nota: 'Entrar por el pasillo del costado.', renglones: [{ id: 4031, nombre: 'Naranja 2,25 L', cantidad: 5, precio: 9000 }, { id: 4032, nombre: 'Agua 1,5 L', cantidad: 2, precio: 6000 }] }
/** Kiosco Pablo: $ 32.000, y debe $ 12.000 de antes. */
export const PABLO: PedidoFalso = { id: 404, cliente: c(4, 'Kiosco Pablo', 'Alberdi 316', '9 a 21'), renglones: [{ id: 4041, nombre: 'Cola 2,25 L', cantidad: 3, precio: 9000 }, { id: 4042, nombre: 'Soda 2 L', cantidad: 1, precio: 5000 }] }
export const DEUDA_DE_PABLO = { id: 390, clienteId: 4, fecha: '2026-12-21', debe: 12000 }
/** Mercadito Luna: 10 fardos y 1 de regalo, $ 90.000. */
export const LUNA: PedidoFalso = { id: 405, cliente: c(5, 'Mercadito Luna', 'Junín 940', '8 a 21'), renglones: [{ id: 4051, nombre: 'Cola 2,25 L', cantidad: 10, precio: 9000 }, { id: 4052, nombre: 'Cola 2,25 L', cantidad: 1, precio: 0, regalo: { de: 4051, cada: 10 } }] }
/** Club San Juan: vale blanco y sin ubicación guardada. */
export const CLUB: PedidoFalso = { id: 406, tipo: 'VB', cliente: c(6, 'Club San Juan', 'Camino al dique, sin número', '16 a 23', { ubicacion: undefined }), renglones: [{ id: 4061, nombre: 'Agua 1,5 L', cantidad: 4, precio: 6000 }] }
/** Autoservicio Norte: $ 60.000, ya pagados. */
export const NORTE: PedidoFalso = { id: 407, pagado: 60000, cliente: c(7, 'Autoservicio Norte', 'Ruta 9, km 4', '8 a 20'), renglones: [{ id: 4071, nombre: 'Agua 1,5 L', cantidad: 10, precio: 6000 }] }
/** Despensa La Esquina: $ 36.000, y ya pagó $ 10.000. */
export const ESQUINA: PedidoFalso = { id: 408, pagado: 10000, cliente: c(8, 'Despensa La Esquina', 'San Martín 1210', '9 a 20'), renglones: [{ id: 4081, nombre: 'Agua 1,5 L', cantidad: 6, precio: 6000 }] }
/** Un canje: retira 2 vencidos y deja 2 buenos. */
export const CANJE: PedidoFalso = { id: 409, cliente: c(9, 'Maxikiosco Centro', 'Rivadavia 88', '10 a 22'), renglones: [], canje: { retira: 'Naranja 2,25 L', retiraCantidad: 2, deja: 'Naranja 2,25 L', dejaCantidad: 2 } }

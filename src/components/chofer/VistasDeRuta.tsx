/** La ruta: antes de salir, la parada que toca, todas las paradas, cómo quedó cada una y el final. */
import type { ReactElement } from 'react'
import { googleMapsNavUrl } from '../../utils/navegacion'
import { atiende, borradorDe, cobroSinPagos, cuentaDe, deudaDeAntes, enCorto, esCanje, esValeBlanco, hora, lineasDe, plata, vuelveAlDeposito, type Borrador, type MotivoCorreccion, type ParadaReparto } from '../../utils/paradaReparto'
import { comoQuedo, faltaEnviar, type ParadaVista, type RutaDelChofer } from '../../utils/rutaReparto'
import { claseBoton } from './claseBoton'
import { Bajada, Boton, Lineas, Nota, Renglones, Titulo, Total } from './piezas'
import type { Enfocar } from './VistasDeCarga'

const cuantas = (n: number): string => `${n} ${n === 1 ? 'parada' : 'paradas'}`

export type EstadoDeSalida = '' | 'preparando' | 'lista' | 'sin-senal' | 'sin-lugar'
export function VistaSalida({ enfocar, ruta, estado, deAntes }: { enfocar: Enfocar; ruta: RutaDelChofer | null; estado: EstadoDeSalida; deAntes: number }): ReactElement {
  const paradas = ruta?.paradas ?? []
  return (
    <>
      <Titulo enfocar={enfocar}>{ruta && paradas.length === 0 ? 'Todavía no tenés ruta para hoy' : 'Ruta de hoy'}</Titulo>
      {ruta && <Bajada>{paradas.length === 0 ? 'Cuando la oficina la arme, va a aparecer acá.' : cuantas(paradas.length)}</Bajada>}
      {deAntes > 0 && <Nota><b>{deAntes === 1 ? 'Te queda 1 parada' : `Te quedan ${deAntes} paradas`} de otro día sin enviar.</b> Tocá arriba para verlas.</Nota>}
      {estado === 'sin-senal' && <Nota tono="roja" avisa><b>Para preparar la salida hace falta señal.</b> Buscá señal y tocá de nuevo.</Nota>}
      {ruta?.preparadaEn && estado === 'sin-lugar' ? <Nota avisa><b>La ruta no entró en este teléfono.</b> Con señal anda igual. Sin señal no la vas a poder ver si se cierra la app: llevá la hoja.</Nota>
        : ruta?.preparadaEn ? <Nota tono="verde"><b>Ruta lista en este teléfono.</b> {hora(ruta.preparadaEn)} h, {cuantas(paradas.length)}. Podés salir aunque no haya señal.</Nota>
        : paradas.length > 0 || !ruta ? <Nota><b>Todavía no está en el teléfono.</b> Preparala antes de salir, con señal.</Nota> : null}
      <Renglones items={paradas.map((p, i) => ({ clave: p.pedido_id, cantidad: i + 1, que: p.cliente_nombre }))} />
    </>
  )
}

/** Lo que pasó recién: la que terminó, la que dejó para más tarde o la que marcó la oficina. */
function Recien({ v, que, mandando, onVer }: { v: ParadaVista; que: 'terminada' | 'tarde' | 'oficina'; mandando: boolean; onVer: () => void }): ReactElement {
  const nombre = v.parada.cliente_nombre
  if (que === 'tarde') return <div role="status"><Nota><b className="block">{nombre}: queda para más tarde</b>Te la vuelvo a mostrar al final.</Nota></div>
  if (que === 'oficina') return <div role="status"><Nota tono="celeste"><b className="block">{nombre}</b>{comoQuedo(v, 0)}.</Nota></div>
  const entro = v.salida === 'enviada' || v.quedo === 'oficina'
  const comoFue = v.salida === 'rechazada' || v.salida === 'resuelta' ? '' : v.quedo === 'oficina' ? ': cambio hecho' : v.borrador?.motivo ? ': no se entregó' : ': listo'
  return (
    <div role="status" className={`mb-3 flex items-center justify-between gap-3 rounded-[14px] px-3 py-2.5 text-[15.5px] ${entro ? 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200' : 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200'}`}>
      <span>
        <b className="block">{nombre}{comoFue}</b>{' '}
        {entro ? 'La oficina ya lo tiene.' : v.salida === 'resuelta' ? 'La resolvió la oficina.' : v.salida === 'rechazada' ? 'No entró. Tocá para ver por qué.' : mandando ? 'Guardado acá, enviando…' : 'Guardado acá, falta enviar.'}
      </span>
      {v.quedo === 'terminada' && <button type="button" onClick={onVer} className="min-h-[44px] flex-none font-semibold underline underline-offset-4">Ver o corregir</button>}
    </div>
  )
}

interface VistaParadaProps {
  enfocar: Enfocar; p: ParadaReparto; d: Borrador; corrige: boolean; deHoy: ReadonlySet<number>
  aviso: { id: number; que: 'terminada' | 'tarde' | 'oficina' } | null; avisada: ParadaVista | null; mandando: boolean; onVer: (id: number) => void
}
export function VistaParada({ enfocar, p, d, corrige, deHoy, aviso, avisada, mandando, onVer }: VistaParadaProps): ReactElement {
  const x = p.detalle
  const c = cuentaDe(p, d)
  const debia = deudaDeAntes(p, deHoy)
  const conUbicacion = x.latitud != null && x.longitud != null
  const paga = !esValeBlanco(p) && c.falta === 0
  return (
    <>
      {corrige ? <Nota tono="celeste"><b>¿Cómo fue de verdad?</b> Cargala de nuevo. Le llega a la oficina para que la acepte.</Nota>
        : aviso && avisada && <Recien v={avisada} que={aviso.que} mandando={mandando} onVer={() => { onVer(aviso.id) }} />}
      <Titulo enfocar={enfocar}>{p.cliente_nombre}</Titulo>
      <Bajada>
        {x.direccion ?? 'Sin dirección'}{' '}
        {x.aclaracion && <span className="block text-[15px] text-stone-600 dark:text-stone-300">{x.aclaracion}{' '}</span>}
        {x.horario && <span className="block text-[15px] text-stone-600 dark:text-stone-300">{atiende(x.horario)}{' '}</span>}
      </Bajada>
      {!conUbicacion && <Nota><b>No tiene la ubicación guardada.</b> Guiate por la dirección{x.telefono ? ' o llamá' : ''}.</Nota>}
      {(conUbicacion || x.telefono) && (
        <div className={`my-3 grid gap-2 ${conUbicacion && x.telefono ? 'grid-cols-2' : ''}`}>
          {conUbicacion && <a href={googleMapsNavUrl(x.latitud!, x.longitud!)} target="_blank" rel="noopener noreferrer" className={claseBoton('comun', 'flex items-center justify-center')}>Cómo llego</a>}
          {x.telefono && <a href={`tel:${x.telefono.replace(/[^\d+]/g, '')}`} className={claseBoton('comun', 'flex items-center justify-center')}>Llamar</a>}
        </div>
      )}
      {x.nota && <Nota><b>Nota:</b> {x.nota}</Nota>}
      {esCanje(p) ? (
        <>
          <Renglones items={[{ clave: 'r', cantidad: x.canje!.retira_cantidad, que: `Retirá: ${x.canje!.retira ?? 'producto'}` }, { clave: 'd', cantidad: x.canje!.deja_cantidad, que: `Dejá: ${x.canje!.deja ?? 'producto'}` }]} />
          {x.canje!.observaciones && <Nota>{x.canje!.observaciones}</Nota>}
          <Total rotulo="Cambio de mercadería: no se cobra" />
        </>
      ) : (
        <>
          <Renglones items={x.renglones.map(r => ({ clave: r.id, cantidad: r.cantidad, que: r.regalo ? <>{r.producto} <i className="text-sm font-semibold not-italic text-sky-700 dark:text-sky-300">de regalo</i></> : r.producto }))} />
          {(x.cargo_envio ?? 0) > 0 && <p className="border-t border-stone-200 py-2 text-[15px] dark:border-stone-700">Envío: {plata(x.cargo_envio!)}</p>}
          <Total rotulo={esValeBlanco(p) ? 'Vale blanco' : paga ? 'Ya está paga' : c.deja < c.lleva ? 'Total de lo que dejaste' : 'Total'}>{esValeBlanco(p) ? 'No se cobra' : plata(c.total)}</Total>
          {!esValeBlanco(p) && !paga && c.falta < c.total && <Nota tono="celeste"><b>Ya pagó {plata(c.total - c.falta)}.</b> Faltan {plata(c.falta)}.</Nota>}
          {debia > 0 && <Nota><b>Debe {plata(debia)} de antes.</b> {paga ? 'Si te paga algo de eso, anotalo en la hoja.' : 'Si paga de más, va a esa deuda.'}</Nota>}
        </>
      )}
    </>
  )
}

function Fila({ v, numero, margen, onVer }: { v: ParadaVista; numero: number | null; margen: number; onVer: () => void }): ReactElement {
  const mal = v.quedo === 'cancelada' || v.salida === 'rechazada' || Boolean(v.borrador?.motivo)
  return (
    <li className="border-b border-stone-200 dark:border-stone-700">
      <button type="button" onClick={onVer} className="grid min-h-[60px] w-full grid-cols-[34px_1fr_auto] items-center gap-2.5 py-2.5 text-left text-[16.5px] font-semibold">
        <span className={`grid h-8 w-8 place-items-center rounded-full text-[15px] font-bold ${v.quedo === null ? 'bg-stone-200 dark:bg-stone-700' : mal ? 'bg-orange-700 text-white' : 'bg-green-700 text-white'}`}>{numero ?? '·'}</span>
        <span>{' '}{v.parada.cliente_nombre}{' '}<span className="block text-sm font-normal text-stone-600 dark:text-stone-300">{comoQuedo(v, margen)}</span></span>
        <span className="text-[13px] font-semibold text-amber-800 dark:text-amber-300">{faltaEnviar(v) && ' Falta enviar'}</span>
      </button>
    </li>
  )
}
export function VistaLista({ enfocar, deHoy, deAntes, margen, aMedias, onVer }: { enfocar: Enfocar; deHoy: ParadaVista[]; deAntes: ParadaVista[]; margen: number; aMedias: string | null; onVer: (id: number) => void }): ReactElement {
  return (
    <>
      <Titulo enfocar={enfocar}>Todas las paradas</Titulo>
      {aMedias && <Nota><b>{aMedias} quedó a medio cargar.</b> Tocá «Volver» para seguir.</Nota>}
      <ul>{deHoy.map((v, i) => <Fila key={v.id} v={v} numero={i + 1} margen={margen} onVer={() => { onVer(v.id) }} />)}</ul>
      {deAntes.length > 0 && (
        <>
          <h3 className="mt-5 text-lg font-bold">{deAntes.some(v => v.salida === 'resuelta') ? 'De otra ruta' : 'Sin enviar, de otra ruta'}</h3>
          <ul>{deAntes.map(v => <Fila key={v.id} v={v} numero={null} margen={margen} onVer={() => { onVer(v.id) }} />)}</ul>
        </>
      )}
    </>
  )
}

const PORQUE_EN_REVISION: Record<string, string> = {
  ya_cobrado: 'La oficina ya había cargado un pago de este cliente.', cambio_total: 'El total de la boleta cambió mientras estabas en la calle.', cancelado: 'La boleta se canceló.',
  otro_chofer: 'La boleta la lleva otro.', caja_cerrada: 'Tu caja de ese día ya estaba cerrada.', parada_vieja: 'Es de hace más de una semana.', entrega_sin_aplicar: 'La entrega no se pudo marcar.',
}
const QUE_PIDIO: Record<MotivoCorreccion, string> = {
  plata: 'puse mal la plata', mercaderia: 'puse mal lo que rechazó o faltó', no_se_entrego: 'no se entregó', si_se_entrego: 'sí se entregó', no_era_esta: 'no era esta parada', otra: 'otra cosa',
}
function ComoEsta({ v }: { v: ParadaVista }): ReactElement {
  const c = v.cobro
  if (v.salida === 'rechazada') return <Nota tono="roja"><b>No entró.</b> {v.error?.replace(/\.$/, '')}. Anotala en la hoja y avisá a la oficina.</Nota>
  if (v.salida === 'resuelta') return <Nota tono="verde"><b>La resolvió la oficina.</b> Dijeron: {v.resolucion?.replace(/\.$/, '')}. No hace falta que la mandes.{v.correccionSinSalir && ' La corrección que pediste no salió: si hace falta, contales.'}</Nota>
  if (v.salida === 'pendiente') return <Nota><b>Guardado en este teléfono, falta enviar.</b> Sale cuando haya señal y la app esté abierta.</Nota>
  if (c?.estado === 'para_revisar') return <Nota><b>{PORQUE_EN_REVISION[c.motivos?.[0] ?? ''] ?? 'El cobro no coincide con lo que tiene la oficina.'}</b> Lo tuyo quedó en revisión: no se pierde y no se cuenta dos veces.</Nota>
  const porque = c?.resuelto_motivo ? ` Dijeron: ${c.resuelto_motivo}` : ''
  const repetido = !c?.motivos?.length || c.motivos.includes('ya_cobrado')
  if (c?.estado === 'descartado') return <Nota tono="verde"><b>La oficina ya lo resolvió:</b> {repetido ? 'es la misma plata, no se suma.' : 'este cobro no se suma.'}{porque}</Nota>
  if (c?.estado === 'cobrado' && c.revisar_id != null) return <Nota tono="verde"><b>La oficina ya lo resolvió:</b> {repetido ? 'es otra plata, se suma.' : 'el cobro entró.'}{porque}</Nota>
  if (cobroSinPagos(c)) return <Nota><b>La oficina anuló este cobro.</b>{porque}</Nota>
  if (v.entrega === 'sin_aplicar') return <Nota><b>La tiene que revisar la oficina:</b> la entrega no se pudo marcar.</Nota>
  return <Nota tono="verde"><b>La oficina ya lo tiene.</b></Nota>
}
function Correccion({ v, margen }: { v: ParadaVista; margen: number }): ReactElement | null {
  const k = v.correccion
  if (!k) return null
  if (k.salida === 'rechazada') return <Nota tono="roja"><b>Tu corrección no entró.</b> {k.error?.replace(/\.$/, '')}. Hablá con la oficina.</Nota>
  if (k.estado === 'aceptada') return <Nota tono="verde"><b>La oficina aceptó tu corrección.</b></Nota>
  if (k.estado === 'rechazada') return <Nota tono="roja"><b>La oficina no aceptó tu corrección.</b> Queda como estaba. {k.resuelto_motivo ? `Dijeron: ${k.resuelto_motivo}` : 'Hablá con ellos.'}</Nota>
  return (
    <Nota tono="celeste">
      <b>{k.salida === 'pendiente' ? 'Tu corrección, falta enviarla:' : 'Pediste una corrección:'}</b> {QUE_PIDIO[k.motivo]}{k.nota ? ` (${k.nota})` : ''}.{' '}
      {k.propuesta && !(k.motivo === 'otra' && !k.nota?.startsWith('Ahora sí')) && `Dijiste que fue: ${enCorto(v.parada, borradorDe(k.propuesta), margen)}. `}
      Hasta que la oficina la acepte, no cambia nada.
    </Nota>
  )
}
export function VistaHecha({ enfocar, v, numero, margen }: { enfocar: Enfocar; v: ParadaVista; numero: number; margen: number }): ReactElement {
  return (
    <>
      <Bajada chica>{numero > 0 ? `Parada ${numero}` : 'De otra ruta'}{v.hora && `, ${hora(v.hora)} h`}</Bajada>
      <Titulo enfocar={enfocar}>{v.parada.cliente_nombre}</Titulo>
      {v.quedo === 'terminada' && v.borrador ? <><ComoEsta v={v} /><Correccion v={v} margen={margen} /><Lineas lineas={lineasDe(v.parada, v.borrador, margen, true)} /></>
        : <Nota><b>{comoQuedo(v, margen)}.</b>{v.quedo === 'cancelada' && ' No la entregues: la mercadería vuelve al depósito.'}</Nota>}
    </>
  )
}

interface QuePasoProps { enfocar: Enfocar; v: ParadaVista; ocupado: boolean; error: string | null; onPlata: () => void; onMercaderia: () => void; onNoSeEntrego: () => void; onSiSeEntrego: () => void; onNoEraEsta: () => void; onOtra: () => void }
export function VistaQuePaso({ enfocar, v, ocupado, error, onPlata, onMercaderia, onNoSeEntrego, onSiSeEntrego, onNoEraEsta, onOtra }: QuePasoProps): ReactElement {
  const opciones: Array<[string, () => void]> = v.borrador?.motivo ? [['Sí se entregó', onSiSeEntrego]]
    : [...(cuentaDe(v.parada).falta > 0 ? [['Puse mal la plata', onPlata] as [string, () => void]] : []), ['Puse mal lo que rechazó o faltó', onMercaderia], ['No se entregó', onNoSeEntrego]]
  return (
    <>
      <Titulo enfocar={enfocar}>¿Qué pasó?</Titulo>
      <Bajada chica>Le llega a la oficina. Hasta que lo acepte, no cambia nada.</Bajada>
      {error && <Nota tono="roja" avisa>{error}</Nota>}
      <div className="mt-3 grid gap-2">
        {[...opciones, ['No era esta parada', onNoEraEsta] as const, ['Otra cosa', onOtra] as const].map(([rotulo, hacer]) => <Boton key={rotulo} disabled={ocupado} className="min-h-[56px] text-left text-[17px]" onClick={hacer}>{rotulo}</Boton>)}
      </div>
    </>
  )
}

export function VistaFin({ enfocar, deHoy, sinMandar, noEntraron }: { enfocar: Enfocar; deHoy: ParadaVista[]; sinMandar: number; noEntraron: number }): ReactElement {
  const terminadas = deHoy.filter(v => v.quedo === 'terminada')
  const sacadas = deHoy.filter(v => v.quedo === 'cancelada' && v.parada.sacada).length
  const canceladas = deHoy.filter(v => v.quedo === 'cancelada').length - sacadas
  const sinEntregar = deHoy.filter(v => v.borrador?.motivo || (v.quedo === 'oficina' && v.parada.estado_entrega === 'no_entregado')).length
  const entregadas = deHoy.length - sinEntregar - canceladas - sacadas
  const enLaHoja = terminadas.filter(v => v.borrador?.hoja).length
  const porEnviar = sinMandar - noEntraron
  // Lo que marcó la oficina también vuelve, si no se entregó; de un cambio hecho, lo que retiró.
  const vuelve = vuelveAlDeposito(deHoy.flatMap(v => (v.quedo === 'terminada' ? [{ parada: v.parada, borrador: v.borrador! }]
    : v.quedo === 'cancelada' || v.parada.estado_entrega === 'no_entregado' ? [{ parada: v.parada, borrador: borradorDe({ resultado: 'no_entregado', motivo: 'otro', nota: null, no_entregado: [], cobro: { tipo: 'nada' } }) }]
    : esCanje(v.parada) ? [{ parada: v.parada, borrador: borradorDe({ resultado: 'entregado', motivo: null, nota: null, no_entregado: [], cobro: { tipo: 'nada' } }) }] : [])))
  return (
    <>
      <Titulo enfocar={enfocar}>Ruta terminada</Titulo>
      <Bajada>{[`${entregadas} ${entregadas === 1 ? 'entregada' : 'entregadas'}`, sinEntregar ? `${sinEntregar} sin entregar` : '', canceladas ? `${canceladas} ${canceladas === 1 ? 'cancelada' : 'canceladas'}` : '', sacadas ? `${sacadas} que sacó la oficina` : ''].filter(Boolean).join(' y ')}</Bajada>
      {porEnviar > 0 ? <Nota><b>{porEnviar === 1 ? 'Queda 1' : `Quedan ${porEnviar}`} sin enviar.</b> Cuando vuelva la señal, abrí la app y sale solo.</Nota>
        : noEntraron === 0 && <Nota tono="verde"><b>Todo enviado.</b> La oficina ya lo tiene.</Nota>}
      {noEntraron > 0 && <Nota tono="roja"><b>{noEntraron === 1 ? '1 parada no entró' : `${noEntraron} paradas no entraron`}.</b> Tocá «Ver las paradas» para ver por qué.</Nota>}
      {enLaHoja > 0 && <Nota><b>{enLaHoja === 1 ? '1 cobro está' : `${enLaHoja} cobros están`} en la hoja.</b> Entregala en la oficina.</Nota>}
      <div className="mt-3.5"><Total rotulo="Vuelve al depósito" /></div>
      {vuelve.length ? <Renglones nombre="Vuelve al depósito" items={vuelve.map(x => ({ clave: x.producto, cantidad: x.cantidad, que: x.producto }))} /> : <p className="py-2 text-[17px]">Nada</p>}
      <Nota tono="celeste">Llevá la plata a la oficina: ahí se cuenta.</Nota>
    </>
  )
}

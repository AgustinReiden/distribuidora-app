/**
 * La pantalla del chofer: una parada por vez (dibujo aprobado el 29/12/2026).
 *
 * Hasta «Terminar parada» cambia lo que quiera; después lo corrige la oficina. Por eso antes de terminar dice «Vas a
 * anotar» y nunca que ya se cobró. No muestra el total que tiene que entregar: la plata se cuenta en la oficina.
 *
 * La parada se mira siempre al día, pero desde que empieza a cargarla queda fija (`copia`): lo que se manda dice qué estaba
 * viendo, y si en el medio la oficina la cambió, el cobro queda para revisar.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactElement, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { useAuthData } from '../../contexts/AuthDataContext'
import { useBottomInset } from '../../hooks/useBottomInset'
import { RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles'
import type { Reparto } from '../../hooks/useReparto'
import { borrar, cambiar, type NuevaEnCola } from '../../lib/colaReparto'
import { enviarPendientes, guardarYMandar, llamar, mandarSinGuardar, releer } from '../../lib/envioReparto'
import { nuevoRequestId } from '../../utils/idempotencia'
import { borradorVacio, cuentaDe, envioDe, esCanje, esValeBlanco, lineasDe, motivoDeCorreccion, plata, propuestaDe, repartoDe, type Borrador, type MotivoCorreccion, type ParadaReparto, type Propuesta } from '../../utils/paradaReparto'
import { comoQuedo, siguiente, verRuta, type ParadaVista } from '../../utils/rutaReparto'
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo'
import { Bajada, Boton, EnDos, Lineas, Nota, Titulo } from './piezas'
import { VistaAlgo, VistaComoPago, VistaContar, VistaPorQue } from './VistasDeCarga'
import { VistaFin, VistaHecha, VistaLista, VistaParada, VistaQuePaso, VistaSalida, type EstadoDeSalida } from './VistasDeRuta'

type Vista = 'salida' | 'parada' | 'algo' | 'otra' | 'no' | 'otro' | 'otrac' | 'revisar' | 'lista' | 'hecha' | 'mal' | 'fin'
interface Estado {
  vista: Vista
  /** Por dónde vino, para «Volver». */
  pila: Vista[]
  actual: number | null
  /** La parada como estaba cuando la empezó a cargar. */
  copia: ParadaReparto | null
  d: Borrador | null
  /** La terminada que está mirando o corrigiendo. */
  viendo: number | null
  corrige: { base: Borrador; /** Había dicho que no era esa, y ahora llegó. */ ahoraSi: boolean } | null
  aviso: { id: number; que: 'terminada' | 'tarde' | 'oficina' } | null
  nota: string
  error: string | null
}
const NO_SE_GUARDO = 'No se pudo guardar en este teléfono. Todavía no quedó anotada: hacé lugar en el teléfono o buscá señal, y tocá de nuevo. Mientras tanto, anotala en la hoja.'
const NO_SE_SABE = 'No se pudo guardar en este teléfono y no sabemos si le llegó a la oficina. Buscá señal y tocá de nuevo: no se anota dos veces.'
const YA_SALIO = 'Esta parada ya salió para la oficina mientras la corregías, y desde acá no se puede cambiar. Contales qué pasó.'
/** El toque repetido del dedo cae sobre el botón que apareció en ese lugar: hasta acá no cuenta. */
const TOQUE_REPETIDO_MS = 500

/** Guarda y manda. El mismo envío en todos los intentos: con otra clave o con otra hora sería otra parada. false: no quedó en ningún lado. */
function useGuardarUnaVez(conSenal: boolean): (contenido: string, armar: () => NuevaEnCola, alNoEntrar?: () => void) => Promise<boolean> {
  const intento = useRef<{ contenido: string; item: NuevaEnCola } | null>(null)
  return async (contenido, armar, alNoEntrar) => {
    if (intento.current?.contenido !== contenido) intento.current = { contenido, item: armar() }
    const { item } = intento.current
    try {
      await guardarYMandar(item)
    } catch {
      alNoEntrar?.()
      // Sin lugar para guardarla, con señal todavía se puede mandar derecho. Si no llega, no quedó anotada en ningún lado.
      if (!conSenal || !(await mandarSinGuardar(item))) return false
    }
    intento.current = null
    return true
  }
}

export default function PantallaDelChofer({ reparto, usuario, sucursal, onVolver }: { reparto: Reparto; usuario: string; sucursal: number; onVolver?: () => void }): ReactElement {
  const { ruta, conSenal, envio, sinMandar, pedir } = reparto
  const { perfil } = useAuthData()
  const queryClient = useQueryClient()
  const margen = ruta?.margen ?? 0
  const [est, setEst] = useState<Estado>({ vista: ruta?.preparadaEn ? 'parada' : 'salida', pila: [], actual: null, copia: null, d: null, viendo: null, corrige: null, aviso: null, nota: '', error: null })
  const [cambiosHechos, setCambiosHechos] = useState<ReadonlySet<number>>(new Set())
  const [ocupado, setOcupado] = useState(false)
  const [salida, setSalida] = useState<EstadoDeSalida>('')
  const ilegibles = useRegistroIlegibles()
  const { deHoy, deAntes } = useMemo(() => verRuta(ruta, envio.cola, sucursal, cambiosHechos), [ruta, envio.cola, sucursal, cambiosHechos])
  const buscar = (id: number | null): ParadaVista | null => (id == null ? null : [...deHoy, ...deAntes].find(x => x.id === id) ?? null)

  // ---------------------------------------------------------------- dónde está parado, con la ruta como está ahora
  const e: Estado = { ...est }
  if (!ruta?.preparadaEn && !e.d && !['lista', 'hecha', 'mal', 'otrac'].includes(e.vista)) e.vista = 'salida'
  // La oficina deshizo la que estaba mirando: está por hacer otra vez. Si era de otra ruta y ya salió, no está más.
  if (['hecha', 'mal', 'otrac'].includes(e.vista) && !e.corrige && buscar(e.viendo)?.quedo == null) Object.assign(e, { vista: buscar(e.viendo) ? 'parada' : 'lista', actual: e.viendo, pila: [], d: null, copia: null })
  if ((e.vista === 'parada' || e.vista === 'fin') && !e.d && !e.corrige && buscar(e.actual)?.quedo !== null) {
    const otra = siguiente(deHoy, e.actual)
    if (otra) Object.assign(e, { vista: 'parada', actual: otra.id })
    else e.vista = 'fin'
  }
  const enCurso = buscar(e.corrige ? e.viendo : e.actual)
  const p = e.copia ?? enCurso?.parada ?? null
  const d = e.d ?? borradorVacio()

  const poner = (cambio: Partial<Estado>): void => { setEst({ ...e, error: null, ...cambio }) }
  const ir = (vista: Vista, cambio: Partial<Estado> = {}): void => { poner({ vista, pila: [...e.pila, e.vista], ...cambio }) }
  const cargar = (cambio: Partial<Borrador>, vista: Vista): void => { ir(vista, { d: { ...d, ...cambio }, copia: p }) }
  const LIMPIA: Partial<Estado> = { corrige: null, copia: null, d: null }
  const atras = (): void => {
    const pila = [...e.pila]
    const vista = pila.pop() ?? 'parada'
    if (vista === 'hecha' || vista === 'mal') poner({ vista, pila, ...LIMPIA })
    else if (vista === 'parada') poner(e.corrige ? { vista, pila, d: e.corrige.base } : { vista, pila, d: null, copia: null, aviso: null })
    else poner({ vista, pila, d: e.d && vista !== 'no' && vista !== 'otro' && e.vista !== 'lista' ? { ...e.d, motivo: '' } : e.d })
  }
  const ver = (id: number): void => {
    if (buscar(id)?.quedo) ir('hecha', { viendo: id, ...LIMPIA })
    else poner({ vista: 'parada', pila: [], actual: id, aviso: null, ...LIMPIA })
  }

  // La que tenía adelante la marcó o la canceló la oficina: pasa a la que sigue y lo dice.
  const mostrada = useRef<number | null>(null)
  const adelante = e.vista === 'parada' && !e.corrige ? e.actual : null
  useEffect(() => {
    const antes = deHoy.find(x => x.id === mostrada.current)
    if (antes && antes.id !== adelante && (antes.quedo === 'cancelada' || antes.quedo === 'oficina')) {
      setEst(x => (x.aviso?.id === antes.id ? x : { ...x, aviso: { id: antes.id, que: 'oficina' } }))
    }
    mostrada.current = adelante
  }, [adelante, deHoy])

  // ---------------------------------------------------------------- terminar
  const guardar = useGuardarUnaVez(conSenal)
  const ocupandose = async (que: () => Promise<void>): Promise<void> => {
    if (ocupado) return
    setOcupado(true)
    try { await que() } finally { setOcupado(false) }
  }
  const terminar = (): Promise<void> => ocupandose(async () => {
    // Con lo que tenía cuando la empezó a cargar, esté o no en la hoja que llegó después: ya la dejó y ya cobró.
    if (!p) return
    const listo: Partial<Estado> = { vista: 'parada', pila: [], aviso: { id: p.pedido_id, que: 'terminada' }, ...LIMPIA }
    if (esCanje(p) && !d.motivo) {
      const r = await llamar('completar_cambio_de_parada', { p_pedido_id: p.pedido_id, p_transportista_id: usuario, p_fecha: ruta!.fecha, p_retiro_deposito: false }, sucursal)
      const nueva = await pedir()
      // Si se perdió la respuesta, la hoja dice si quedó hecho.
      if (r.que !== 'entro' && nueva?.paradas.find(x => x.pedido_id === p.pedido_id)?.estado !== 'entregado') {
        poner({ error: r.que === 'rechazo' ? r.error : 'No se pudo marcar el cambio. Probá de nuevo cuando haya señal.' })
        return
      }
      setCambiosHechos(x => new Set(x).add(p.pedido_id))
      poner(listo)
      return
    }
    const bien = await guardar(JSON.stringify([p.recorrido_id, propuestaDe(p, d)]), () => ({
      clave: nuevoRequestId(), usuario, sucursal, tipo: 'parada', pedido_id: p.pedido_id, parada: p, envio: envioDe(p, d, new Date()),
    }))
    poner(bien ? listo : { error: conSenal ? NO_SE_SABE : NO_SE_GUARDO })
  })

  // ---------------------------------------------------------------- «Me equivoqué»
  const pedirCorreccion = (motivo: MotivoCorreccion, nota: string | null, propuesta: Propuesta | null): Promise<void> => ocupandose(async () => {
    const v = buscar(e.viendo)
    if (!v) { poner({ error: YA_SALIO }); return }
    if (v.salida === 'resuelta') { poner({ error: `La oficina ya resolvió esta parada mientras la corregías. Dijeron: ${v.resolucion ?? ''}. Si hay que cambiar algo, contales.` }); return }
    // Vuelve a la parada en el acto y la corrección aparece al quedar guardada. Si el teléfono no la guarda, vuelve acá y lo dice.
    const hecha: Estado = { ...e, vista: 'hecha', pila: [], error: null, ...LIMPIA }
    let volvio = false
    setEst(hecha)
    const bien = await guardar(JSON.stringify([v.id, motivo, nota, propuesta]), () => ({
      clave: nuevoRequestId(), usuario, sucursal: v.sucursal, tipo: 'correccion', pedido_id: v.parada.pedido_id, parada: v.parada,
      envio: { parada_id: v.parada_id, motivo, nota, propuesta }, de: v.enCola?.clave,
    }), () => { volvio = true; setEst(e) })
    if (!bien) { setEst({ ...e, error: conSenal ? NO_SE_SABE : NO_SE_GUARDO }); return }
    // Vale lo último que pidió: lo de antes, si no había salido, ya no va.
    const vieja = v.correccion?.enCola
    if (vieja != null && v.correccion?.salida !== 'enviada') { await borrar([vieja]); await releer() }
    if (volvio) setEst(hecha)
  })
  const mandarCorreccion = (): void => {
    const v = buscar(e.viendo)
    if (!p || !e.corrige) return
    if (!v) { poner({ error: YA_SALIO }); return }
    const antes = propuestaDe(v.parada, v.borrador!)
    const ahora = propuestaDe(p, d)
    if (e.corrige.ahoraSi) { void pedirCorreccion('otra', 'Ahora sí llegué: la cargo como fue', ahora); return }
    if (JSON.stringify(antes) === JSON.stringify(ahora)) { poner({ error: 'Es igual a lo que ya está cargado: no hay nada para corregir.' }); return }
    void pedirCorreccion(motivoDeCorreccion(antes, ahora), null, ahora)
  }
  const corregir = (base: Borrador, vista: Vista, ahoraSi = false): void => { ir(vista, { corrige: { base, ahoraSi }, d: base, copia: buscar(e.viendo)!.parada }) }
  const preparar = (): Promise<void> => ocupandose(async () => {
    setSalida('preparando')
    setSalida(await reparto.preparar())
  })
  const probarDeNuevo = (id: number): Promise<void> => ocupandose(async () => {
    await cambiar(id, { estado: 'pendiente', error: null })
    await releer()
    void enviarPendientes()
  })

  // Lo que entró cambia pedidos y saldos en las otras pantallas de quien además vende.
  useEffect(() => {
    if (envio.entraron > 0) for (const q of ['pedidos', 'clientes', 'pagos', 'recorridos']) void queryClient.invalidateQueries({ queryKey: [q] })
  }, [envio.entraron, queryClient])

  // ---------------------------------------------------------------- toques, foco y avisos flotantes
  const cambioDeVista = useRef(-Infinity)
  const titulo = useRef<HTMLElement | null>(null)
  const cuerpo = useRef<HTMLDivElement>(null)
  const lugar = `${e.vista}/${e.actual}/${e.viendo}/${e.corrige != null}`
  useLayoutEffect(() => { cambioDeVista.current = performance.now() }, [lugar, conSenal])
  useLayoutEffect(() => {
    if (cuerpo.current) cuerpo.current.scrollTop = 0
    titulo.current?.focus({ preventScroll: true })
  }, [lugar])
  const frenarRepetido = (ev: MouseEvent): void => {
    if (!(ev.target as Element).closest('button, a') || performance.now() - cambioDeVista.current >= TOQUE_REPETIDO_MS) return
    ev.preventDefault()
    ev.stopPropagation()
  }
  const pie = useRef<HTMLDivElement>(null)
  const [altoDelPie, setAltoDelPie] = useState(0)
  useLayoutEffect(() => {
    if (!pie.current) return
    const medir = (): void => { setAltoDelPie(pie.current?.offsetHeight ?? 0) }
    medir()
    const o = new ResizeObserver(medir)
    o.observe(pie.current)
    return () => { o.disconnect() }
  }, [])
  useBottomInset(`${altoDelPie}px`)
  const enfocar = useCallback((el: HTMLElement | null) => { titulo.current = el }, [])

  // ---------------------------------------------------------------- lo que se puede hacer con el cobro
  const c = p ? cuentaDe(p, d) : null
  const cobrar = (cobro: Partial<Borrador>): void => { cargar({ efectivo: 0, otro: 0, resto: '', hoja: false, motivo: '', tocado: false, ...cobro }, 'revisar') }
  const pieDelCobro = (): ReactNode => {
    if (!p || !c) return null
    if (esCanje(p)) return conSenal ? <Boton tipo="entrega" onClick={() => { cargar({}, 'revisar') }}>Cambio hecho</Boton> : <Nota>Para marcar el cambio hace falta señal.</Nota>
    const parte = c.deja < c.lleva
    const entregue = parte ? 'Entregué el resto' : 'Entregué todo'
    if (c.falta === 0) return <Boton tipo="entrega" detalle={esValeBlanco(p) ? 'vale blanco, no se cobra' : 'ya estaba paga'} onClick={() => { cobrar({}) }}>{entregue}</Boton>
    // En la prueba, sin señal no se cobra con la app (decisión 4 del 29/12). Una corrección sí dice cómo pagó.
    if (!conSenal && !e.corrige) return <Boton tipo="entrega" detalle="el cobro lo anoto en la hoja" onClick={() => { cobrar({ hoja: true }) }}>{entregue}</Boton>
    return (
      <>
        <Boton tipo="entrega" detalle="en efectivo, justo" onClick={() => { cobrar({ efectivo: c.falta }) }}>{parte ? entregue : 'Entregué'} y me pagó {plata(c.falta)}</Boton>
        <EnDos>
          <Boton tipo="transfirio" detalle={plata(c.falta)} onClick={() => { cobrar({ resto: 'transferencia', otro: c.falta }) }}>Me transfirió</Boton>
          <Boton onClick={() => { cargar({ efectivo: 0, otro: 0, resto: '', hoja: false, tocado: false }, 'otra') }}>Pagó distinto o debe</Boton>
        </EnDos>
        {e.corrige?.base.hoja && <Boton tipo="link" onClick={() => { cobrar({ hoja: true }) }}>El cobro quedó en la hoja</Boton>}
      </>
    )
  }
  const volver = <Boton tipo="link" onClick={atras}>Volver</Boton>
  const noSePudo = <Boton tipo="problema" onClick={() => { cargar({}, 'no') }}>No se pudo entregar</Boton>
  const deHoyDelCliente = new Set(deHoy.map(x => x.id))

  const noEntraron = envio.cola.filter(x => x.tipo === 'parada' && x.estado === 'rechazada').length

  // ---------------------------------------------------------------- las vistas
  const pantalla = (): { cuerpo: ReactNode; pie: ReactNode } => {
    const v = buscar(e.viendo)
    switch (e.vista) {
      case 'salida': return {
        cuerpo: <VistaSalida enfocar={enfocar} ruta={ruta} estado={salida} deAntes={deAntes.filter(x => x.salida !== 'resuelta').length} />,
        pie: ruta?.preparadaEn ? <Boton tipo="principal" onClick={() => { poner({ vista: 'parada', pila: [] }) }}>Ir a la primera parada</Boton>
          : ruta && ruta.paradas.length === 0 ? <Boton tipo="principal" disabled={ocupado} onClick={() => { void ocupandose(async () => { await pedir() }) }}>Buscar de nuevo</Boton>
          : <Boton tipo="principal" disabled={ocupado} onClick={() => { void preparar() }}>Preparar salida</Boton>,
      }
      case 'lista': return {
        cuerpo: <VistaLista enfocar={enfocar} deHoy={deHoy} deAntes={deAntes} margen={margen} aMedias={e.d && !e.corrige && enCurso ? enCurso.parada.cliente_nombre : null} onVer={ver} />,
        pie: <Boton tipo="principal" onClick={atras}>Volver</Boton>,
      }
      case 'fin': return {
        cuerpo: <VistaFin enfocar={enfocar} deHoy={deHoy} sinMandar={sinMandar} noEntraron={noEntraron} />,
        pie: <Boton tipo="principal" onClick={() => { ir('lista') }}>Ver las paradas</Boton>,
      }
      case 'hecha': if (v) return {
        cuerpo: <VistaHecha enfocar={enfocar} v={v} numero={deHoy.indexOf(v) + 1} margen={margen} />,
        pie: (
          <>
            {v.salida === 'rechazada' && <Boton tipo="principal" disabled={ocupado} onClick={() => { void probarDeNuevo(v.enCola!.id) }}>Probar de nuevo</Boton>}
            {v.quedo === 'terminada' && v.salida !== 'rechazada' && v.salida !== 'resuelta' && (
              <>
                {v.correccion?.estado === 'pendiente' && v.correccion.motivo === 'no_era_esta' && <Boton tipo="principal" onClick={() => { corregir(borradorVacio(), 'parada', true) }}>Ahora sí estoy acá: cargarla</Boton>}
                <Boton onClick={() => { ir('mal') }}>{v.correccion?.estado === 'pendiente' ? 'Cambiar lo que pedí' : 'Me equivoqué'}</Boton>
              </>
            )}
            {volver}
          </>
        ),
      }; break
      case 'mal': if (v?.borrador) return {
        cuerpo: <VistaQuePaso enfocar={enfocar} v={v} ocupado={ocupado} error={e.error}
          onPlata={() => { corregir(v.borrador!, 'parada') }} onMercaderia={() => { corregir(v.borrador!, 'algo') }}
          onNoSeEntrego={() => { corregir(borradorVacio(), 'no') }} onSiSeEntrego={() => { corregir(borradorVacio(), 'parada') }}
          onNoEraEsta={() => { void pedirCorreccion('no_era_esta', null, null) }} onOtra={() => { ir('otrac', { nota: '' }) }} />,
        pie: volver,
      }; break
      case 'otrac': if (v?.borrador) {
        const mandar = (): void => { if (e.nota.trim().length < 3) poner({ error: 'Escribí qué pasó.' }); else void pedirCorreccion('otra', e.nota.trim(), propuestaDe(v.parada, v.borrador!)) }
        return {
          cuerpo: <VistaContar enfocar={enfocar} rotulo="Contáselo a la oficina" texto={e.nota} error={e.error} onCambiar={nota => { poner({ nota }) }} />,
          pie: <><Boton tipo="principal" disabled={ocupado} onClick={mandar}>Mandar a la oficina</Boton>{volver}</>,
        }
      } break
      default:
    }
    if (!p || !c) return { cuerpo: null, pie: volver }
    switch (e.vista) {
      case 'algo': return {
        cuerpo: <VistaAlgo enfocar={enfocar} p={p} d={d} onCambiar={cambio => { poner({ d: { ...d, ...cambio } }) }} />,
        pie: <>{c.nada ? <><Nota>No dejaste nada: es una parada sin entregar.</Nota>{noSePudo}</> : c.deja < c.lleva || e.corrige ? pieDelCobro() : null}{volver}</>,
      }
      case 'otra': {
        const r = repartoDe(p, d, margen)
        const falta = !(d.efectivo > 0 || d.otro > 0 || d.resto === 'debe') || (r.debe > 0 && d.resto !== 'debe' && !(d.otro > 0))
        return {
          cuerpo: <VistaComoPago enfocar={enfocar} p={p} d={d} margen={margen} deHoy={deHoyDelCliente} onCambiar={cambio => { poner({ d: { ...d, ...cambio } }) }} />,
          pie: <><AvisoCamposEnRojo /><Boton tipo="principal" disabled={falta || ilegibles.hay} onClick={() => { ir('revisar') }}>Seguir</Boton>{volver}</>,
        }
      }
      case 'no': return {
        cuerpo: <VistaPorQue enfocar={enfocar} onTarde={e.corrige ? undefined : () => {
          reparto.dejarParaMasTarde(p.pedido_id)
          const otra = siguiente(deHoy.map(x => (x.id === e.actual ? { ...x, masTarde: true } : x)), e.actual)
          poner({ vista: 'parada', pila: [], actual: otra?.id ?? e.actual, aviso: { id: e.actual!, que: 'tarde' }, ...LIMPIA })
        }} onMotivo={motivo => { cargar({ motivo, nota: '' }, motivo === 'otro' ? 'otro' : 'revisar') }} />,
        pie: volver,
      }
      case 'otro': return {
        cuerpo: <VistaContar enfocar={enfocar} rotulo="Contalo en pocas palabras" texto={d.nota} error={e.error} onCambiar={nota => { poner({ d: { ...d, nota } }) }} />,
        pie: <><Boton tipo="principal" onClick={() => { if (d.nota.trim().length < 3) poner({ error: 'Escribí qué pasó.' }); else ir('revisar') }}>Seguir</Boton>{volver}</>,
      }
      case 'revisar': return {
        cuerpo: (
          <>
            <Bajada chica>{p.cliente_nombre}</Bajada>
            <Titulo enfocar={enfocar}>{e.corrige ? 'Cómo fue de verdad' : 'Vas a anotar'}</Titulo>
            {!e.corrige && enCurso?.quedo === 'cancelada' && <Nota avisa><b>{comoQuedo(enCurso, margen)} mientras la cargabas.</b> Si ya la dejaste, terminala igual: la oficina la revisa. Si no, no la entregues.</Nota>}
            {e.error && <Nota tono="roja" avisa>{e.error}</Nota>}
            <Lineas lineas={lineasDe(p, d, margen)} />
          </>
        ),
        pie: (
          <>
            {e.corrige ? <Boton tipo="entrega" disabled={ocupado} onClick={mandarCorreccion}>Mandar a la oficina</Boton>
              : <Boton tipo="entrega" disabled={ocupado} onClick={() => { void terminar() }}>Terminar parada</Boton>}
            <Boton tipo="link" disabled={ocupado} onClick={atras}>Cambiar algo</Boton>
          </>
        ),
      }
      default: return {
        cuerpo: <VistaParada enfocar={enfocar} p={p} d={d} corrige={e.corrige != null} deHoy={deHoyDelCliente} aviso={e.corrige ? null : e.aviso} avisada={buscar(e.aviso?.id ?? null)} mandando={envio.mandando && conSenal}
          onVer={id => { ir('hecha', { viendo: id, ...LIMPIA }) }} />,
        pie: (
          <>
            {pieDelCobro()}
            {esCanje(p) ? noSePudo : <EnDos><Boton onClick={() => { cargar({}, 'algo') }}>Rechazó o faltó algo</Boton>{noSePudo}</EnDos>}
            {e.corrige && <Boton tipo="link" onClick={atras}>No mandar nada</Boton>}
          </>
        ),
      }
    }
  }
  const { cuerpo: contenido, pie: botones } = pantalla()

  const faltan = deHoy.filter(x => x.quedo === null).length
  const donde = ['hecha', 'mal', 'otrac'].includes(e.vista) || e.corrige ? e.viendo : e.actual
  const numero = deHoy.findIndex(x => x.id === donde) + 1
  const cabeza = e.vista === 'salida' ? 'Antes de salir' : e.vista === 'fin' || e.vista === 'lista' ? 'Ruta de hoy'
    : numero === 0 ? 'Parada de otro día' : e.corrige ? `Corrección, parada ${numero}` : `Parada ${numero} de ${deHoy.length}`
  const bajo = e.vista === 'salida' ? perfil?.nombre ?? '' : e.vista === 'lista' ? 'Tocá una para verla' : faltan ? `Faltan ${faltan}. Ver todas` : 'Ver todas'
  const porEnviar = sinMandar - noEntraron
  const colaTexto = [porEnviar ? `${porEnviar} por enviar` : '', noEntraron ? `${noEntraron} no entr${noEntraron === 1 ? 'ó' : 'aron'}` : ''].filter(Boolean).join(', ')

  return (
    <div onClickCapture={frenarRepetido} className="relative -mx-4 -mb-6 -mt-4 flex h-[calc(100dvh-var(--header-h))] flex-col overflow-hidden bg-stone-50 leading-snug text-stone-900 dark:bg-stone-900 dark:text-stone-100">
      <header className="flex flex-none items-center gap-2.5 bg-brand-700 px-4 py-2 text-white">
        {onVolver && <button type="button" aria-label="Salir de la ruta" onClick={onVolver} className="-ml-2 flex h-11 w-11 flex-none items-center justify-center rounded-full"><ArrowLeft className="h-6 w-6" aria-hidden="true" /></button>}
        <button type="button" disabled={e.vista === 'salida' && deAntes.length === 0} onClick={() => { if (e.vista !== 'lista') ir('lista') }} className="min-h-[44px] flex-1 text-left text-[17px] font-semibold leading-tight">
          {cabeza}<span className="block text-[13.5px] font-normal text-brand-100">{' '}{bajo}</span>
        </button>
        <span role="status" className={`rounded-full px-3 py-1 text-right text-[13px] font-semibold ${conSenal && !noEntraron ? 'bg-white/15 text-white' : 'bg-amber-300 text-amber-950'}`}>
          {[conSenal ? 'Con señal' : 'Sin señal', colaTexto].filter(Boolean).join(', ')}
        </span>
      </header>
      <div aria-hidden="true" className="flex h-1.5 flex-none gap-0.5 bg-brand-900">
        {deHoy.map(x => <i key={x.id} className={`flex-1 ${x.quedo === null ? (x.id === e.actual && e.vista !== 'salida' ? 'bg-white' : 'bg-white/20') : x.quedo === 'cancelada' || x.borrador?.motivo ? 'bg-orange-400' : 'bg-green-400'}`} />)}
      </div>
      <RegistroIlegiblesContext.Provider value={ilegibles.registro}>
        <div ref={cuerpo} className="flex-1 overflow-y-auto overscroll-contain px-4 pb-5 pt-3.5">{contenido}</div>
        <div ref={pie} className="grid flex-none gap-2 border-t border-stone-200 bg-white px-3.5 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3 shadow-[0_-10px_20px_-16px_rgba(28,25,23,.4)] dark:border-stone-700 dark:bg-stone-950">{botones}</div>
      </RegistroIlegiblesContext.Provider>
    </div>
  )
}

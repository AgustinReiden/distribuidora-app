/**
 * La ruta del chofer en su teléfono: pedirla, guardarla para cuando no haya señal y mandar lo que termina.
 *
 * No pasa por TanStack Query: su caché vive en memoria y acá lo que importa es lo que queda si se apaga el teléfono. La hoja
 * se guarda con las de la pantalla de hoy (`rutaOfflineCache`), así que cerrar sesión también la borra.
 */
import { useNotification } from '../contexts/NotificationContext'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { borrar, leerCola, type EnCola } from '../lib/colaReparto'
import { arrancar, avisarContacto, faltaMandar, fotoDelEnvio, llamar, oirEnvio, releer, type FotoDelEnvio } from '../lib/envioReparto'
import { pedirAlmacenamientoPersistente } from '../lib/offlineDb'
import { guardarRuta, leerRuta } from '../lib/rutaOfflineCache'
import { fechaDeRuta } from '../utils/fechaRuta'
import type { ParadaReparto } from '../utils/paradaReparto'
import { conLasSacadas, type RutaDelChofer } from '../utils/rutaReparto'

/** Cada cuánto se vuelve a pedir la hoja con la pantalla abierta: la oficina la puede cambiar en el día. */
const REFRESCO_MS = 5 * 60_000
/** Con el teléfono creyendo que hay señal y sin llegar a la oficina, nadie avisa cuándo volvió: se prueba. */
const PROBAR_SENAL_MS = 15_000
/** Cuánto se espera para saber qué pantalla mostrar; después, si cambió, se ve la próxima vez que abra. */
const ESPERA_DE_LA_PANTALLA_MS = 8_000

interface MiReparto { fecha: string; pantalla_nueva?: boolean; margen_redondeo?: number; paradas: ParadaReparto[] }

const oirSenal = (f: () => void): (() => void) => {
  window.addEventListener('online', f)
  window.addEventListener('offline', f)
  return () => { window.removeEventListener('online', f); window.removeEventListener('offline', f) }
}
const haySenal = (): boolean => navigator.onLine !== false

/** Manda lo pendiente de ese usuario mientras la app esté abierta, en la pantalla que sea. Devuelve cómo va. */
export function useEnvioReparto(usuario: string | null | undefined): FotoDelEnvio {
  useEffect(() => (usuario ? arrancar(usuario) : undefined), [usuario])
  return useSyncExternalStore(oirEnvio, fotoDelEnvio)
}

const clavePantalla = (sucursal: number, usuario: string): string => `reparto-pantalla:${sucursal}:${usuario}`
function pantallaRecordada(sucursal: number, usuario: string): boolean | null {
  try {
    const v = localStorage.getItem(clavePantalla(sucursal, usuario))
    return v === null || v === undefined ? null : v === 'nueva'
  } catch { return null }
}
function recordarPantalla(sucursal: number, usuario: string, nueva: boolean): void {
  try { localStorage.setItem(clavePantalla(sucursal, usuario), nueva ? 'nueva' : 'de-hoy') } catch { /* se pregunta la próxima */ }
}

export interface Reparto {
  ruta: RutaDelChofer | null
  /** null: todavía no se sabe. */
  pantallaNueva: boolean | null
  /** Hay señal y el último intento llegó. */
  conSenal: boolean
  envio: FotoDelEnvio
  sinMandar: number
  /** Vuelve a pedir la hoja; null si no se pudo. */
  pedir: () => Promise<RutaDelChofer | null>
  preparar: () => Promise<'lista' | 'sin-senal' | 'sin-lugar'>
  dejarParaMasTarde: (pedidoId: number) => void
}

export function useReparto(usuario: string, sucursal: number): Reparto {
  const envio = useEnvioReparto(usuario)
  const enLinea = useSyncExternalStore(oirSenal, haySenal)
  const lugar = `reparto:${usuario}`
  const [ruta, setRuta] = useState<RutaDelChofer | null>(() => {
    const { hoy, ayer } = fechaDeRuta()
    return leerRuta<RutaDelChofer>(sucursal, lugar, ayer ? [hoy, ayer] : hoy)?.datos ?? null
  })
  const [pantallaNueva, setPantallaNueva] = useState<boolean | null>(() => pantallaRecordada(sucursal, usuario) ?? (haySenal() ? null : false))
  const [abierta] = useState(() => Date.now())
  const rutaRef = useRef(ruta)
  const turnos = useRef({ pedido: 0, puesto: 0 })
  const montado = useRef(true)
  const notificar = useNotification()
  const avisar = useRef(notificar)
  useEffect(() => { avisar.current = notificar }, [notificar])
  useEffect(() => { montado.current = true; return () => { montado.current = false } }, [])

  /** La deja en la pantalla y en el teléfono; false si no la pudo guardar. Sólo se guarda la que ya se preparó. */
  const poner = useCallback((r: RutaDelChofer): boolean => {
    rutaRef.current = r
    setRuta(r)
    if (!r.preparadaEn) return true
    guardarRuta(sucursal, lugar, r.fecha, r)
    const quedo = leerRuta<RutaDelChofer>(sucursal, lugar, r.fecha)?.datos
    return quedo != null && JSON.stringify(quedo) === JSON.stringify(r)
  }, [sucursal, lugar])

  const pedir = useCallback(async (): Promise<RutaDelChofer | null> => {
    const turno = ++turnos.current.pedido
    // Lo que ya entró ANTES de pedirla viene en la hoja: después se puede sacar del teléfono. Menos la parada que espera una
    // corrección sin número: el número está en ella.
    const guardado = (await leerCola(usuario)).filter(x => x.sucursal === sucursal)
    const esperadas = new Set(guardado.map(x => (x.tipo === 'correccion' && x.envio.parada_id == null ? x.de : undefined)))
    let r = await llamar<MiReparto | null>('mi_reparto', {}, sucursal)
    const { ayer } = fechaDeRuta()
    if (r.que === 'entro' && ayer && r.datos?.paradas?.length === 0) {
      // De madrugada, la de ayer puede seguir en la calle.
      const deAyer = await llamar<MiReparto | null>('mi_reparto', { p_fecha: ayer }, sucursal)
      if (deAyer.que === 'entro' && deAyer.datos?.paradas?.length) r = { ...deAyer, datos: { ...deAyer.datos, pantalla_nueva: r.datos.pantalla_nueva } }
    }
    if (!montado.current) return null
    const pronto = Date.now() - abierta < ESPERA_DE_LA_PANTALLA_MS
    if (r.que !== 'entro' || !Array.isArray(r.datos?.paradas)) {
      setPantallaNueva(p => p ?? false)
      return null
    }
    const { fecha, pantalla_nueva, margen_redondeo, paradas } = r.datos
    recordarPantalla(sucursal, usuario, pantalla_nueva === true)
    setPantallaNueva(p => (p === null || pronto ? pantalla_nueva === true : p))
    if (turno < turnos.current.puesto) return rutaRef.current
    turnos.current.puesto = turno
    const antes = rutaRef.current?.fecha === fecha ? rutaRef.current : null
    const nueva: RutaDelChofer = { fecha, margen: Number(margen_redondeo ?? 0), paradas: antes?.preparadaEn ? conLasSacadas(antes.paradas, paradas) : paradas, preparadaEn: antes?.preparadaEn ?? null, tarde: antes?.tarde ?? [] }
    const deEstaHoja = (x: EnCola): boolean => paradas.some(p => p.pedido_id === x.pedido_id && p.recorrido_id === x.parada.recorrido_id)
    // La que la oficina dio por resuelta se ve mientras dure esa ruta, también si la sacaron de la hoja.
    const deEstaRuta = (x: EnCola): boolean => nueva.paradas.some(p => p.pedido_id === x.pedido_id && p.recorrido_id === x.parada.recorrido_id)
    const sobran = guardado.filter(x => (x.estado === 'enviada' && !esperadas.has(x.clave)) || (x.estado === 'rechazada' && x.tipo === 'correccion' && !deEstaHoja(x)) || (x.estado === 'resuelta' && !deEstaRuta(x)))
    if (poner(nueva) && sobran.length) {
      // Una corrección que no entró, de una parada que ya no se ve: es la última vez que se le puede decir.
      // La que resolvió la oficina, igual.
      for (const x of sobran) {
        if (x.estado === 'rechazada') avisar.current.warning(`No entró tu corrección de ${x.parada.cliente_nombre}: ${x.error ?? 'hablá con la oficina'}`, { persist: true })
        if (x.estado === 'resuelta' && x.tipo === 'parada') avisar.current.info(`La oficina resolvió tu parada de ${x.parada.cliente_nombre}: ${x.resolucion ?? ''}`, { persist: true })
      }
      await borrar(sobran.map(x => x.id))
      await releer()
    }
    return nueva
  }, [usuario, sucursal, abierta, poner])

  useEffect(() => { void pedir() }, [pedir])
  // Volvió la señal, o entró algo: la hoja cambió.
  const veces = useRef({ enLinea, entraron: envio.entraron })
  useEffect(() => {
    const antes = veces.current
    veces.current = { enLinea, entraron: envio.entraron }
    if ((enLinea && !antes.enLinea) || (envio.entraron !== antes.entraron && pantallaNueva)) void pedir()
  }, [enLinea, envio.entraron, pantallaNueva, pedir])
  useEffect(() => {
    if (pantallaNueva !== null) return
    const t = setTimeout(() => { setPantallaNueva(p => p ?? false) }, ESPERA_DE_LA_PANTALLA_MS)
    return () => { clearTimeout(t) }
  }, [pantallaNueva])
  useEffect(() => {
    if (!pantallaNueva) return
    avisarContacto(sucursal)
    const refrescar = (): void => { if (haySenal() && document.visibilityState !== 'hidden') void pedir() }
    const cada = setInterval(refrescar, REFRESCO_MS)
    document.addEventListener('visibilitychange', refrescar)
    return () => { clearInterval(cada); document.removeEventListener('visibilitychange', refrescar) }
  }, [pantallaNueva, sucursal, pedir])

  useEffect(() => {
    if (!pantallaNueva || !enLinea || !envio.fallaRed) return
    let t: ReturnType<typeof setTimeout>
    let sigue = true
    const probar = (): void => { t = setTimeout(() => { void pedir().finally(() => { if (sigue) probar() }) }, PROBAR_SENAL_MS) }
    probar()
    return () => { sigue = false; clearTimeout(t) }
  }, [pantallaNueva, enLinea, envio.fallaRed, pedir])

  const preparar = useCallback(async (): Promise<'lista' | 'sin-senal' | 'sin-lugar'> => {
    if (!haySenal()) return 'sin-senal'
    const r = await pedir()
    if (!r) return 'sin-senal'
    void pedirAlmacenamientoPersistente()
    return poner({ ...r, preparadaEn: new Date().toISOString() }) ? 'lista' : 'sin-lugar'
  }, [pedir, poner])

  const dejarParaMasTarde = useCallback((pedidoId: number): void => {
    const r = rutaRef.current
    if (r) poner({ ...r, tarde: [...r.tarde.filter(x => x !== pedidoId), pedidoId] })
  }, [poner])

  const sinMandar = useMemo(() => envio.cola.filter(faltaMandar).length, [envio.cola])
  // Sin leer lo guardado en el teléfono, una parada ya terminada se vería sin hacer.
  return { ruta, pantallaNueva: pantallaNueva && !(envio.lista && envio.usuario === usuario) ? null : pantallaNueva, conSenal: enLinea && !envio.fallaRed, envio, sinMandar, pedir, preparar, dejarParaMasTarde }
}

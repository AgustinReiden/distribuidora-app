/** Lo que el chofer va marcando de una parada: qué no dejó, cómo pagó, por qué no se pudo. */
import { useId, type ReactElement } from 'react'
import type { MotivoNoEntrega } from '../../constants/motivosNoEntrega'
import { cuentaDe, deudaDeAntes, esValeBlanco, MOTIVOS_DE_LA_PARADA, NOMBRE_FORMA, plata, regalosPerdidos, repartoDe, sacado, type Borrador, type ParadaReparto, type Resto } from '../../utils/paradaReparto'
import { NumberInput } from '../ui/NumberInput'
import { Bajada, Boton, EnDos, Nota, Titulo, Total } from './piezas'

export type Enfocar = (e: HTMLElement | null) => void
interface DeCarga { enfocar: Enfocar; p: ParadaReparto; d: Borrador; onCambiar: (cambio: Partial<Borrador>) => void }
const CHICO = 'min-h-[44px] flex-none rounded-full border border-stone-300 bg-white px-3.5 py-1 text-[14.5px] font-semibold dark:border-stone-600 dark:bg-stone-800'
const CAMPO = 'w-full rounded-[14px] border border-stone-500 bg-white text-stone-900 dark:border-stone-500 dark:bg-stone-800 dark:text-stone-50'

/** «¿Qué no dejaste?» */
export function VistaAlgo({ enfocar, p, d, onCambiar }: DeCarga): ReactElement {
  const c = cuentaDe(p, d)
  const perdidos = regalosPerdidos(p, d)
  const poner = (cual: 'rechazo' | 'falto', id: number, n: number): void => {
    const como = { ...d.como }
    if (cual === 'rechazo' && n === 0) delete como[id]
    onCambiar({ [cual]: { ...d[cual], [id]: n }, como })
  }
  return (
    <>
      <Titulo enfocar={enfocar}>¿Qué no dejaste?</Titulo>
      <Bajada chica>Lo que rechazó vuelve al depósito. Lo que faltó no estaba en el camión.</Bajada>
      {p.detalle.renglones.map(r => r.regalo ? (
        <div key={r.id} className="border-t border-stone-200 py-3 text-[17px] font-semibold dark:border-stone-700">
          {r.producto} de regalo{' '}
          <span className="block text-[14.5px] font-normal text-stone-600 dark:text-stone-300">{perdidos[r.id] ? `Se pierde el regalo: no ${perdidos[r.id] === 1 ? 'lo dejes' : `dejes ${perdidos[r.id]}`}` : 'Se lo queda'}</span>
        </div>
      ) : (
        <div key={r.id} role="group" aria-label={r.producto} className="border-t border-stone-200 py-3 dark:border-stone-700">
          <div className="flex items-start justify-between gap-2.5">
            <p className="text-[17px] font-semibold">
              {r.producto}{' '}
              <span className="block text-[14.5px] font-normal text-stone-600 dark:text-stone-300">Llevaba {r.cantidad}{sacado(d, r.id) > 0 && `, quedan ${r.cantidad - sacado(d, r.id)}`}</span>
            </p>
            <button type="button" className={CHICO} aria-label={`Rechazó todo: ${r.producto}`} onClick={() => { onCambiar({ rechazo: { ...d.rechazo, [r.id]: r.cantidad }, falto: { ...d.falto, [r.id]: 0 } }) }}>Rechazó todo</button>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2.5">
            {([['rechazo', 'Rechazó'], ['falto', 'Faltó']] as const).map(([cual, rotulo]) => {
              const n = d[cual][r.id] ?? 0
              const mas = 'h-12 rounded-xl border border-stone-300 bg-white text-2xl leading-none disabled:opacity-40 dark:border-stone-600 dark:bg-stone-800'
              return (
                <div key={cual} className="grid grid-cols-[48px_1fr_48px] items-center text-center">
                  <span className="col-span-3 mb-1 text-left text-[14.5px] font-semibold">{rotulo}</span>
                  <button type="button" className={mas} disabled={n === 0} aria-label={`${rotulo}: uno menos de ${r.producto}`} onClick={() => { poner(cual, r.id, n - 1) }}>−</button>
                  <b className={`text-[21px] ${n > 0 ? 'text-amber-700 dark:text-amber-300' : ''}`}>{n}</b>
                  <button type="button" className={mas} disabled={sacado(d, r.id) >= r.cantidad} aria-label={`${rotulo}: uno más de ${r.producto}`} onClick={() => { poner(cual, r.id, n + 1) }}>+</button>
                </div>
              )
            })}
          </div>
          {(d.rechazo[r.id] ?? 0) > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-2">
              {([['roto', 'Está roto'], ['vencido', 'Está vencido']] as const).map(([como, rotulo]) => (
                <button key={como} type="button" aria-pressed={d.como[r.id] === como} className={`${CHICO} aria-pressed:border-amber-600 aria-pressed:bg-amber-100 aria-pressed:text-amber-900 dark:aria-pressed:bg-amber-950 dark:aria-pressed:text-amber-200`}
                  onClick={() => { const nuevo = { ...d.como }; if (nuevo[r.id] === como) delete nuevo[r.id]; else nuevo[r.id] = como; onCambiar({ como: nuevo }) }}>{rotulo}</button>
              ))}
            </div>
          )}
        </div>
      ))}
      {!esValeBlanco(p) && cuentaDe(p).falta > 0 && <Total rotulo={c.estimado ? 'Total estimado' : 'Total ahora'}>{plata(c.total)}</Total>}
      {c.estimado && <Nota>Hay una promoción: el total final lo confirma la oficina.</Nota>}
    </>
  )
}

/** «¿Cómo pagó?» */
export function VistaComoPago({ enfocar, p, d, margen, deHoy, onCambiar }: DeCarga & { margen: number; deHoy: ReadonlySet<number> }): ReactElement {
  const idEfectivo = useId()
  const idOtro = useId()
  const { falta } = cuentaDe(p, d)
  const debia = deudaDeAntes(p, deHoy)
  const resta = falta - d.efectivo
  /** Falta plata y no es un redondeo: hay que decir qué pasa con lo demás. */
  const hayResto = (n: number, efectivo: number): boolean => n > margen || (n > 0 && efectivo === 0)
  const alCambiarEfectivo = (efectivo: number): void => {
    const queda = falta - efectivo
    const resto: Resto = d.resto === 'debe' && !hayResto(queda, efectivo) ? '' : d.resto
    const otraForma = resto !== '' && resto !== 'debe'
    onCambiar({ efectivo, resto, otro: !otraForma ? 0 : d.tocado ? d.otro : hayResto(queda, efectivo) ? queda : 0 })
  }
  const elegir = (forma: Exclude<Resto, ''>): void => {
    const resto: Resto = d.resto === forma ? '' : forma
    onCambiar({ resto, tocado: false, otro: resto === '' || resto === 'debe' || !hayResto(resta, d.efectivo) ? 0 : resta })
  }
  const r = repartoDe(p, d, margen)
  const dice = [
    d.otro > 0 && d.resto !== '' && d.resto !== 'debe' ? `${d.resto === 'transferencia' ? 'Dice que transfirió' : NOMBRE_FORMA[d.resto]} ${plata(d.otro)}` : '',
    r.redondeo !== 0 ? `La diferencia de ${plata(Math.abs(r.redondeo))} va como redondeo` : '',
    r.aLoViejo > 0 ? `${plata(r.aLoViejo)} van a lo que debía de antes` : '',
    r.aFavor > 0 ? `${plata(r.aFavor)} le quedan a favor` : '',
    r.debe > 0 && (d.otro > 0 || d.resto === 'debe') ? `Queda debiendo ${plata(r.debe)}` : '',
  ].filter(Boolean)
  return (
    <>
      <Titulo enfocar={enfocar}>¿Cómo pagó?</Titulo>
      <Bajada>Son {plata(falta)}{debia > 0 && `, y debe ${plata(debia)} de antes`}</Bajada>
      <label htmlFor={idEfectivo} className="mb-1.5 mt-3.5 block font-semibold">En efectivo</label>
      <NumberInput id={idEfectivo} value={d.efectivo || null} onChange={alCambiarEfectivo} commitOnChange emptyValue={0} autoComplete="off" className={`${CAMPO} h-[60px] px-3.5 text-[26px] font-bold`} />
      {(hayResto(resta, d.efectivo) || debia > 0 || d.resto !== '') && (
        <>
          <p className="mb-2 mt-4 font-semibold">{!hayResto(resta, d.efectivo) ? '¿Te dio algo más?' : d.efectivo > 0 ? `Faltan ${plata(resta)} ¿El resto?` : 'O de otra forma'}</p>
          <EnDos>
            {hayResto(resta, d.efectivo) && <Boton apretado={d.resto === 'debe'} onClick={() => { elegir('debe') }}>Queda debiendo</Boton>}
            {(['transferencia', 'cheque', 'tarjeta'] as const).map(f => <Boton key={f} apretado={d.resto === f} onClick={() => { elegir(f) }}>{NOMBRE_FORMA[f]}</Boton>)}
          </EnDos>
        </>
      )}
      {d.resto !== '' && d.resto !== 'debe' && (
        <>
          <label htmlFor={idOtro} className="mb-1.5 mt-3.5 block font-semibold">¿Cuánto?</label>
          <NumberInput id={idOtro} value={d.otro || null} onChange={otro => { onCambiar({ otro, tocado: true }) }} commitOnChange emptyValue={0} autoComplete="off" className={`${CAMPO} h-[60px] px-3.5 text-[26px] font-bold`} />
        </>
      )}
      <div role="status">{dice.length > 0 && <Nota tono={r.debe > 0 ? 'amarilla' : 'verde'}><b>{dice.join('. ')}.</b></Nota>}</div>
    </>
  )
}

/** «¿Por qué no se pudo?» */
export function VistaPorQue({ enfocar, onTarde, onMotivo }: { enfocar: Enfocar; onTarde?: () => void; onMotivo: (m: MotivoNoEntrega) => void }): ReactElement {
  return (
    <>
      <Titulo enfocar={enfocar}>¿Por qué no se pudo?</Titulo>
      <div className="mt-3 grid gap-2">
        {onTarde && <Boton tipo="transfirio" className="min-h-[56px] text-left text-[17px]" detalle="queda pendiente en la ruta" onClick={onTarde}>Paso más tarde</Boton>}
        {MOTIVOS_DE_LA_PARADA.map(m => <Boton key={m.valor} className="min-h-[56px] text-left text-[17px]" onClick={() => { onMotivo(m.valor) }}>{m.label}</Boton>)}
      </div>
    </>
  )
}

/** «¿Qué pasó?», para escribirlo. */
export function VistaContar({ enfocar, rotulo, texto, error, onCambiar }: { enfocar: Enfocar; rotulo: string; texto: string; error: string | null; onCambiar: (t: string) => void }): ReactElement {
  const id = useId()
  return (
    <>
      <Titulo enfocar={enfocar}>¿Qué pasó?</Titulo>
      <label htmlFor={id} className="mb-1.5 mt-3.5 block font-semibold">{rotulo}</label>
      <input id={id} type="text" autoComplete="off" maxLength={120} value={texto} aria-invalid={error != null || undefined} onChange={ev => { onCambiar(ev.target.value) }} className={`${CAMPO} h-[52px] px-3.5 text-[17px]`} />
      {error && <Nota tono="roja" avisa>{error}</Nota>}
    </>
  )
}

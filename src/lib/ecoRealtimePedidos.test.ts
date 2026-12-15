import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { commitDe, anotarLlegada, yaVeElCommit, seguirLecturas, VIGENCIA_COTA_MS, _reiniciarEcoRealtime } from './ecoRealtimePedidos'

describe('commitDe', () => {
  it('lee el commit_timestamp y lo redondea para arriba (Date.parse trunca los µs)', () => {
    expect(commitDe({ commit_timestamp: '2026-12-15T12:00:00.123456Z' })).toBe(Date.parse('2026-12-15T12:00:00.123Z') + 1)
  })

  it('sin fracción de segundo, el margen es de un segundo', () => {
    expect(commitDe({ commit_timestamp: '2026-12-15T12:00:00Z' })).toBe(Date.parse('2026-12-15T12:00:00Z') + 1000)
  })

  it('sin commit, o con uno que no se entiende, null', () => {
    expect(commitDe({ new: { id: 1 } })).toBeNull()
    expect(commitDe({ commit_timestamp: 'ayer' })).toBeNull()
    expect(commitDe(null)).toBeNull()
  })
})

/**
 * Una consulta ya ve un evento si su última lectura que terminó bien arrancó
 * después del commit, en hora del server. El teléfono puede tener la hora
 * corrida: acá el server va 10 s adelantado (el desfase llegada − commit es
 * −10.000 más la latencia).
 */
describe('yaVeElCommit', () => {
  const SERVER_ADELANTE = 10_000
  let qc: QueryClient
  let dejar: () => void
  let reloj: number

  beforeEach(() => {
    _reiniciarEcoRealtime()
    reloj = 1_000_000
    vi.spyOn(performance, 'now').mockImplementation(() => reloj - performance.timeOrigin)
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    dejar = seguirLecturas(qc.getQueryCache())
  })
  afterEach(() => {
    dejar()
    vi.restoreAllMocks()
  })

  /** Hora del server cuando en el teléfono es `t`. */
  const server = (t: number) => t + SERVER_ADELANTE

  async function leer(clave: string, fallar = false) {
    await qc.fetchQuery({
      queryKey: [clave],
      queryFn: async () => { if (fallar) throw new Error('sin señal'); return 1 },
      staleTime: 0,
    }).catch(() => undefined)
    return qc.getQueryCache().find({ queryKey: [clave] })!
  }

  it('la lectura que arrancó después del commit lo ve', async () => {
    const commit = server(reloj)
    anotarLlegada(commit, reloj + 80) // llegó 80 ms después del commit
    reloj += 200
    const q = await leer('a')
    expect(yaVeElCommit(q, commit)).toBe(true)
  })

  it('la que arrancó antes del commit no', async () => {
    const q = await leer('a')
    reloj += 200
    const commit = server(reloj)
    anotarLlegada(commit, reloj + 80)
    expect(yaVeElCommit(q, commit)).toBe(false)
  })

  // La latencia más chica vista es la que acota: una lectura que arrancó antes
  // de que pase esa latencia desde el commit no se da por buena aunque de
  // verdad haya sido después. Se pierde el ahorro, no el dato.
  it('la cuenta se equivoca del lado de recargar', async () => {
    const commit = server(reloj)
    anotarLlegada(commit, reloj + 80)
    reloj += 50
    const q = await leer('a')
    expect(yaVeElCommit(q, commit)).toBe(false)
  })

  it('una lectura que falló no cuenta', async () => {
    const commit = server(reloj)
    anotarLlegada(commit, reloj + 80)
    reloj += 200
    await leer('a')
    reloj += 10
    const q = await leer('a', true)
    expect(yaVeElCommit(q, commit)).toBe(false)
  })

  it('setQueryData no es una lectura', async () => {
    const commit = server(reloj)
    anotarLlegada(commit, reloj + 80)
    reloj += 200
    qc.setQueryData(['b'], 5)
    const q = qc.getQueryCache().find({ queryKey: ['b'] })!
    expect(yaVeElCommit(q, commit)).toBe(false)
  })

  // La revisión: el reloj monotónico del teléfono no lo corrige NTP y se
  // desvía del de la base. Una cota de hace horas puede quedar por debajo del
  // desfase de hoy: sólo valen las del último minuto.
  it('una cota de hace más de un minuto no sirve', async () => {
    const commitViejo = server(reloj)
    anotarLlegada(commitViejo, reloj + 80)
    reloj += VIGENCIA_COTA_MS + 1000
    const q = await leer('a')
    expect(yaVeElCommit(q, server(reloj - 500))).toBe(false)
    // Con un evento reciente, vuelve a servir.
    const commit = server(reloj + 10)
    anotarLlegada(commit, reloj + 90)
    reloj += 300
    const q2 = await leer('a')
    expect(yaVeElCommit(q2, commit)).toBe(true)
  })

  it('sin ningún evento todavía no hay cota: no', async () => {
    reloj += 200
    const q = await leer('a')
    expect(yaVeElCommit(q, server(reloj - 100))).toBe(false)
  })
})

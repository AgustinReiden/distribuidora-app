/**
 * Con el mes siguiente en el selector (10-6), una meta que todavía no arrancó se ve. La base la da como
 * «adelantado» (0 de logrado contra 0 de ritmo esperado): en pantalla tiene que decir que no empezó.
 */
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import BarraProgresoMeta from './BarraProgresoMeta'
import type { AvanceMeta } from '../../hooks/queries'

const META = {
  id: 1,
  tipo_meta: 'facturacion',
  unidad: '$',
  alcance: { tipo: 'global', id: null, nombre: null },
  desde: '2027-01-01',
  hasta: '2027-01-31',
  dias_periodo: 31,
  dias_transcurridos: 0,
  periodo_personalizado: false,
  objetivo: 100,
  logrado: 0,
  pct: 0,
  objetivo_prorrateado: 0,
  estado: 'adelantado',
} as unknown as AvanceMeta

describe('BarraProgresoMeta · mes que todavía no empezó', () => {
  it('dice «Todavía no empezó» y no «Adelantado»', () => {
    render(<BarraProgresoMeta meta={META} />)
    expect(screen.getByText('Todavía no empezó')).toBeInTheDocument()
    expect(screen.queryByText('Adelantado')).not.toBeInTheDocument()
  })

  it('el primer día del mes ya muestra el estado de siempre', () => {
    render(<BarraProgresoMeta meta={{ ...META, dias_transcurridos: 1, estado: 'en_curso' }} />)
    expect(screen.getByText('En progreso')).toBeInTheDocument()
  })
})

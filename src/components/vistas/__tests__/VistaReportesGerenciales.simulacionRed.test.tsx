/**
 * D11 en la Red (decisión del dueño del 28/11; T7 de #1677): la simulación de comisión usa el % de
 * la sucursal de CADA venta. Tucumán al 2 %, Taco Pozo al 3 %, en la Red: $ 100.000 de cada una
 * simulan $ 2.000 y $ 3.000 ($ 5.000). La cuenta la hace el server (kpis.comision_simulacion y, por
 * vendedor, comision_simulada_base / _venta); el front la muestra mientras nadie toque el %. Si
 * alguien tipea un %, simula ese % plano para todos, como siempre.
 *
 * La vista se importa DIRECTO, no por el container (lazy, flake del PR #514).
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../lib/supabase', () => ({
  supabase: { rpc: vi.fn(), from: vi.fn() },
}));
vi.mock('../../../utils/excel', () => ({ createMultiSheetExcel: vi.fn() }));
vi.mock('../reportes-gerenciales/charts', () => ({
  EvolucionChart: () => <div />, DiarioChart: () => <div />, VendedoresChart: () => <div />,
  CategoriasChart: () => <div />, WaterfallChart: () => <div />, CobranzaDonut: () => <div />,
  BonifPromosChart: () => <div />,
}));
vi.mock('../../../hooks/queries/useReporteGerencialQuery', () => ({
  usePosicionFiscalQuery: () => ({ data: null, isLoading: false }),
}));

import VistaReportesGerenciales from '../VistaReportesGerenciales';
import { money } from '../reportes-gerenciales/formato';
import type { ReporteGerencial } from '../../../hooks/queries/useReporteGerencialQuery';

const $$ = (x: number): string => money(x).replace(/\s/g, ' ');

const VENDEDORES = [
  { id: 'u-tuc', nombre: 'Tucu', rol: 'preventista', pedidos: 1, venta: 100000, margen_comercial: 30000, bonif: 0,
    base_nc: 100000, comision_simulada_base: 2000, comision_simulada_venta: 2000 },
  { id: 'u-taco', nombre: 'Taco', rol: 'preventista', pedidos: 1, venta: 100000, margen_comercial: 30000, bonif: 0,
    base_nc: 100000, comision_simulada_base: 3000, comision_simulada_venta: 3000 },
];

function reporte(porSucursal = true): ReporteGerencial {
  return {
    meta: {
      sucursal_id: null, sucursal_nombre: 'Red', desde: '2026-11-01', hasta: '2026-11-30',
      generado_at: '2026-11-28T12:00:00Z', incluye_no_entregados: false,
    },
    kpis: {
      venta: 200000, pedidos: 2, clientes: 2, ticket: 100000, clientes_nuevos: 0,
      cmv: 140000, bonif: 0, unidades: 20, unidades_bonif: 0,
      margen_comercial: 60000, margen_neto: 60000, base_comision: 200000,
      // El % de la sucursal activa (Tucumán), para el campo.
      comision_pct_default: 2,
      comision_simulacion: { por_sucursal: porSucursal, base: 5000, venta: 5000 },
      mermas: 0, compras: 0, ingreso_sin_costo: 0,
    },
    mensual: [], vendedores: VENDEDORES, categorias: [], top_productos: [], top_clientes: [],
    cobranza: { formas: [], cobrado: 0, pendiente: 0 },
    serie_diaria: [], flags: { ingreso_sin_costo: 0, pct_sin_costo: 0 },
    alertas: [],
  } as unknown as ReporteGerencial;
}

const periodo = {
  key: 'nov', label: 'Noviembre 2026', desde: '2026-11-01', hasta: '2026-11-30',
  esMes: true, periodoMes: '2026-11-01', parcial: false,
};

function renderVista(r: ReporteGerencial) {
  return render(
    <MemoryRouter><VistaReportesGerenciales
      reporte={r}
      loading={false}
      error={null}
      sucursalSel={null}
      periodoSel={periodo}
      opcionesSucursal={[{ id: 1, nombre: 'Tucumán' }, { id: 2, nombre: 'Taco Pozo' }]}
      opcionesPeriodo={[periodo]}
      onSucursal={vi.fn()}
      onPeriodo={vi.fn()}
      onRango={vi.fn()}
      incluirNoEntregados={false}
      onIncluirNoEntregados={vi.fn()}
      comparar={false}
      onComparar={vi.fn()}
      metas={null}
      metasEditable={false}
      onGuardarMeta={vi.fn()}
      guardandoMeta={false}
      analisis={null}
      comisionCalculada={null}
      comisionPorVendedor={null}
    /></MemoryRouter>
  );
}

async function abrirDetalle(user: ReturnType<typeof userEvent.setup>) {
  const toggle = screen.getAllByRole('button').find(b => /detalle/i.test(b.textContent ?? ''));
  if (toggle) await user.click(toggle);
}

const filaDe = (nombre: string): HTMLElement => screen.getByText(nombre).closest('tr') as HTMLElement;

describe('VistaReportesGerenciales › simulación de comisión en la Red', () => {
  it('cada venta simula con el % de su sucursal: $ 2.000 + $ 3.000 = $ 5.000', async () => {
    const user = userEvent.setup();
    renderVista(reporte());
    expect(screen.getByText('Comisión % de cada sucursal')).toBeInTheDocument();
    await abrirDetalle(user);
    expect(within(filaDe('Tucu')).getByText($$(2000))).toBeInTheDocument();
    expect(within(filaDe('Taco')).getByText($$(3000))).toBeInTheDocument();
    const tabla = screen.getByText('Vendedor').closest('table') as HTMLElement;
    const total = within(tabla).getByText('Total').closest('tr') as HTMLElement;
    expect(within(total).getByText($$(5000))).toBeInTheDocument();
  });

  it('con un % tipeado simula ese % plano para todos', async () => {
    const user = userEvent.setup();
    renderVista(reporte());
    await abrirDetalle(user);
    const input = screen.getByLabelText('Porcentaje de comisión a simular');
    await user.clear(input);
    await user.type(input, '10');
    expect(within(filaDe('Tucu')).getByText($$(10000))).toBeInTheDocument();
    expect(within(filaDe('Taco')).getByText($$(10000))).toBeInTheDocument();
    expect(screen.queryByText('Comisión % de cada sucursal')).toBeNull();
  });

  it('con un mismo % en todas (o una sucursal elegida) es el % plano de siempre', async () => {
    const user = userEvent.setup();
    renderVista(reporte(false));
    expect(screen.getByText('Comisión 2%')).toBeInTheDocument();
    await abrirDetalle(user);
    expect(within(filaDe('Taco')).getByText($$(2000))).toBeInTheDocument();
  });
});

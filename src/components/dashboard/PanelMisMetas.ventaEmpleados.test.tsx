/** #1727: la venta a empleados va en una línea aparte del avance de metas, con lo que dice la configuración. */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import PanelMisMetas from './PanelMisMetas';
import type { AvanceMetasResultado } from '../../hooks/queries';

function avance(ventaMes?: AvanceMetasResultado['venta_mes']): AvanceMetasResultado {
  return {
    preventista_id: 'p1',
    nombre: 'Ana',
    periodo: '2026-12-01',
    dias_transcurridos: 2,
    dias_periodo: 31,
    metas: [{
      id: 1, tipo_meta: 'facturacion', unidad: '$',
      alcance: { tipo: 'global', id: null, nombre: null },
      desde: '2026-12-01', hasta: '2026-12-31', dias_periodo: 31, dias_transcurridos: 2, periodo_personalizado: false,
      marca_id: null, categoria_id: null, producto_ids: null,
      objetivo: 100000, logrado: 1000, pct: 1, objetivo_prorrateado: 6451.61, estado: 'en_riesgo',
    }] as unknown as AvanceMetasResultado['metas'],
    resumen: { total: 1, cumplidas: 0, en_riesgo: 1 },
    productos_sin_marca: 0,
    venta_mes: ventaMes,
  };
}

describe('PanelMisMetas › venta a empleados (#1727)', () => {
  it('con venta a empleados, la muestra aparte y dice que no cuenta para metas', () => {
    render(<PanelMisMetas avance={avance({ clientes: 1000, empleados: 800, empleados_cuenta_metas: false })} />);
    expect(screen.getByText('Venta a clientes')).toBeInTheDocument();
    expect(screen.getByText(/Venta a empleados/)).toHaveTextContent('no cuenta para metas');
  });

  it('si la configuración dice que cuenta, lo dice', () => {
    render(<PanelMisMetas avance={avance({ clientes: 1000, empleados: 800, empleados_cuenta_metas: true })} />);
    expect(screen.getByText(/Venta a empleados/)).toHaveTextContent('cuenta para metas, salvo lo pagado con adelanto');
  });

  it('M3: sin metas en el mes, igual muestra la venta a empleados', () => {
    const sinMetas = { ...avance({ clientes: 0, empleados: 400, empleados_cuenta_metas: false }), metas: [] };
    render(<PanelMisMetas avance={sinMetas} />);
    expect(screen.getByText(/Venta a empleados/)).toHaveTextContent('no cuenta para metas');
  });

  it('M4: con sucursales configuradas distinto (null), dice que depende de cada una', () => {
    render(<PanelMisMetas avance={avance({ clientes: 1000, empleados: 800, empleados_cuenta_metas: null })} />);
    expect(screen.getByText(/Venta a empleados/)).toHaveTextContent('según la configuración de cada sucursal');
  });

  it('sin venta a empleados (o una respuesta de antes), no agrega nada', () => {
    const { rerender } = render(<PanelMisMetas avance={avance({ clientes: 1000, empleados: 0, empleados_cuenta_metas: false })} />);
    expect(screen.queryByText('Venta a clientes')).not.toBeInTheDocument();
    rerender(<PanelMisMetas avance={avance()} />);
    expect(screen.queryByText('Venta a clientes')).not.toBeInTheDocument();
    const { container } = render(<PanelMisMetas avance={{ ...avance({ clientes: 10, empleados: 0, empleados_cuenta_metas: false }), metas: [] }} />);
    expect(container).toBeEmptyDOMElement();
  });
});

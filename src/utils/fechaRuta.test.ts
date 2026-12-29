/**
 * `fechaDeRuta` — qué día de ruta le toca ver al chofer.
 *
 * El bug que cubre: la query filtraba `fecha = hoy` a secas, así que a las
 * 00:05 la ruta que el chofer está haciendo pasaba a ser "de ayer" y la
 * pantalla le decía que el administrador todavía no armó la suya. Con el camión
 * cargado y media ruta sin entregar.
 */
import { describe, it, expect } from 'vitest';
import { fechaDeRuta, fechaPropuestaDeRuta } from './fechaRuta';

describe('fechaDeRuta', () => {
  describe('en la madrugada acepta la ruta de ayer', () => {
    it('devuelve hoy y el día anterior', () => {
      expect(fechaDeRuta('2026-08-19', 0)).toEqual({ hoy: '2026-08-19', ayer: '2026-08-18' });
      expect(fechaDeRuta('2026-08-19', 5).ayer).toBe('2026-08-18');
    });

    it('cruza el principio de mes', () => {
      expect(fechaDeRuta('2026-08-01', 1).ayer).toBe('2026-07-31');
    });

    it('cruza el principio de año', () => {
      expect(fechaDeRuta('2026-01-01', 1).ayer).toBe('2025-12-31');
    });

    // Argentina es UTC-3: anclar a mediodía evita que el `new Date` se corra un
    // día al normalizar a la zona local.
    it('no se corre un día por zona horaria', () => {
      expect(fechaDeRuta('2026-03-01', 1).ayer).toBe('2026-02-28');
      expect(fechaDeRuta('2024-03-01', 1).ayer).toBe('2024-02-29');
    });
  });

  /**
   * Pasada la madrugada, "no tenés ruta" es la respuesta correcta. Hay decenas
   * de recorridos que quedaron `en_curso` de días pasados porque nada los
   * cierra: sin este corte, un chofer sin ruta hoy veria la de ayer —con
   * paradas ya entregadas— a las diez de la mañana.
   */
  describe('durante el día NO ofrece la de ayer', () => {
    it.each([6, 10, 15, 23])('a las %i hs devuelve ayer = null', hora => {
      expect(fechaDeRuta('2026-08-19', hora)).toEqual({ hoy: '2026-08-19', ayer: null });
    });
  });
});

describe('fechaPropuestaDeRuta', () => {
  it.each([
    ['lunes', '2026-12-28', '2026-12-29'],
    ['jueves, fin de año', '2026-12-31', '2027-01-01'],
    ['viernes', '2027-01-01', '2027-01-02'],
    ['domingo', '2027-01-03', '2027-01-04'],
  ])('el %s propone el día siguiente', (_dia, hoy, propuesta) => {
    expect(fechaPropuestaDeRuta(hoy)).toBe(propuesta);
  });

  it('el sábado propone el lunes: los domingos no se reparte', () => {
    expect(fechaPropuestaDeRuta('2027-01-02')).toBe('2027-01-04');
    expect(fechaPropuestaDeRuta('2027-01-30')).toBe('2027-02-01');
  });

  it.each([
    ['martes', '2027-01-05', '2027-01-05'],
    ['sábado', '2027-01-02', '2027-01-02'],
    ['domingo', '2027-01-31', '2027-02-01'],
  ])('en la sucursal que reparte el mismo día, el %s %s propone %s', (_dia, hoy, propuesta) => {
    expect(fechaPropuestaDeRuta(hoy, true)).toBe(propuesta);
  });
});

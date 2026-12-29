/**
 * Qué día de recorrido le corresponde ver al chofer.
 *
 * Vive acá y no dentro de `useRecorridoActivoQuery` a propósito: es una función
 * pura de fechas, y tenerla en el módulo de la query obligaba a construir el
 * cliente de Supabase sólo para importarla. En CI —donde no hay `.env`— eso
 * explota al importar, y el test ni siquiera llega a correr.
 */
import { fechaLocalISO, sumarDiasAFechaISO } from './formatters';

const esDomingo = (fecha: string): boolean => new Date(`${fecha}T12:00:00Z`).getUTCDay() === 0;

/**
 * La fecha que propone «Armar ruta»: mañana, salvo que mañana sea domingo. La ruta se arma el día
 * anterior y los domingos no se reparte, así que la del sábado es la del lunes (decisión del dueño,
 * 29/12). Con la fecha del domingo, el lunes el chofer no la ve en su teléfono y para la oficina es
 * una ruta de ayer sin cerrar. Es sólo lo que se propone: el domingo se puede elegir. Los feriados no
 * se conocen acá; esa fecha se cambia a mano.
 *
 * `mismoDia`: la sucursal arma la ruta y la reparte ese día (`politicas_comerciales.ruta_sale_mismo_dia`,
 * decisión del dueño, 29/12). Propone hoy, también el sábado; el domingo, el lunes.
 */
export function fechaPropuestaDeRuta(hoy = fechaLocalISO(), mismoDia = false): string {
  if (mismoDia && !esDomingo(hoy)) return hoy;
  const manana = sumarDiasAFechaISO(hoy, 1);
  return esDomingo(manana) ? sumarDiasAFechaISO(hoy, 2) : manana;
}

/** Hasta esta hora local, una ruta de ayer todavía puede estar en curso. */
export const HORA_CORTE_RUTA_DE_AYER = 6;

/**
 * Devuelve la fecha de hoy y, sólo en la madrugada, la de ayer.
 *
 * La query filtraba `fecha = hoy` a secas y dejaba sin ruta a quien cruza la
 * medianoche terminando el reparto: a las 00:05 la ruta que está haciendo pasa
 * a ser "de ayer" y la pantalla le decía que el administrador todavía no armó
 * la suya, con el camión cargado.
 *
 * Pero aceptar la de ayer SIEMPRE es peor que el bug original. En producción hay
 * decenas de recorridos que quedaron `en_curso` de días pasados porque nada los
 * cierra, así que un chofer sin ruta hoy vería la de ayer —con paradas ya
 * entregadas— a las diez de la mañana. De ahí la ventana: sólo en la madrugada,
 * que es cuando "ayer" de verdad significa "el turno que todavía no terminé".
 * Pasada esa hora, no tener ruta es la respuesta correcta.
 *
 * La causa de fondo (recorridos que nunca se cierran) la ataca, desde #1056,
 * el cierre diario de `.github/workflows/cerrar-recorridos.yml`. La ventana
 * sigue: el cierre sólo toca días pasados y puede correr con horas de atraso.
 */
export function fechaDeRuta(
  hoy = fechaLocalISO(),
  horaLocal = new Date().getHours(),
): { hoy: string; ayer: string | null } {
  if (horaLocal >= HORA_CORTE_RUTA_DE_AYER) return { hoy, ayer: null };
  // Mediodía como ancla: evita que el `new Date` se corra un día al normalizar
  // a la zona local (Argentina es UTC-3).
  const d = new Date(`${hoy}T12:00:00`);
  d.setDate(d.getDate() - 1);
  return { hoy, ayer: fechaLocalISO(d) };
}

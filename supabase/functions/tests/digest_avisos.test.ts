/**
 * Las rutas que quedaron abiertas y las transferencias sin verificar, en el resumen del admin. La cuenta la prueba scripts/test-avisos-rutas-transferencias-telefonos.sql.
 */
import { assertEquals } from "jsr:@std/assert@1";
import { formatMetricasAdmin } from "../telegram-digest/admin.ts";
import { filtrarMetricas } from "../telegram-digest/secciones.ts";
import { formatCurrency } from "../_shared/format.ts";

const RUTA = { sucursal: "Tucumán", chofer: "Raúl", fecha: "2026-12-28", dias: 1, sin_marcar: 2 };
const TRANSF = { sucursal: "Tucumán", cantidad: 3, monto: 45000, mas_vieja: "2026-12-22", dias: 7 };

Deno.test("B1 · la ruta de ayer con dos boletas sin marcar", () => {
  assertEquals(formatMetricasAdmin({ rutas_abiertas: [RUTA] }), "🚩 Tucumán: la ruta de Raúl del 28/12 quedó abierta, con 2 boletas sin marcar.");
});
Deno.test("B2 · la misma a los 3 días y con una sola", () => {
  assertEquals(
    formatMetricasAdmin({ rutas_abiertas: [{ ...RUTA, dias: 3, fecha: "2026-12-26", sin_marcar: 1 }] }),
    "🚩 Tucumán: la ruta de Raúl del 26/12 sigue abierta hace 3 días, con 1 boleta sin marcar.",
  );
});
Deno.test("B3 · tres transferencias sin verificar", () => {
  assertEquals(
    formatMetricasAdmin({ transferencias_sin_verificar: [TRANSF] }),
    `🏦 Tucumán: 3 transferencias sin verificar por ${formatCurrency(45000)}. La más vieja es del 22/12 (hace 7 días).`,
  );
});
Deno.test("B4 · una sola, de ayer", () => {
  assertEquals(
    formatMetricasAdmin({ transferencias_sin_verificar: [{ ...TRANSF, cantidad: 1, monto: 5000, mas_vieja: "2026-12-28", dias: 1 }] }),
    `🏦 Tucumán: 1 transferencia sin verificar por ${formatCurrency(5000)}. Es del 28/12 (ayer).`,
  );
});
Deno.test("B5 · (cuidar) sin nada que avisar no aparece ningún renglón", () => {
  assertEquals(formatMetricasAdmin({ rutas_abiertas: [], transferencias_sin_verificar: [] }), "");
});
Deno.test("B6 · cada una se prende y se apaga por separado", () => {
  const m = { rutas_abiertas: [RUTA], transferencias_sin_verificar: [TRANSF] };
  assertEquals(filtrarMetricas(m, ["transferencias"]), { transferencias_sin_verificar: [TRANSF] });
  assertEquals(filtrarMetricas(m, ["rutas_abiertas"]), { rutas_abiertas: [RUTA] });
  assertEquals(filtrarMetricas(m, ["ventas"]), {});
});

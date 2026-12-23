// Tests de que el request de optimizeTours pase la VALIDACIÓN de Google.
//
// Route Optimization rechaza el request entero —no la parada— si una ventana
// horaria viola sus reglas, y la edge function cae en silencio a computeRoutes.
// Así se estuvo usando el fallback en toda ruta con franjas horarias. Los casos
// salen de los logs de prod (function_logs, "Route Optimization falló"):
//
//   10/10 11:18Z  shipments[0,label=7475] ... outside global time window
//   09/10 17:44Z  shipments[1,label=7284] ... outside global time window
//   09/10 17:43Z  shipments[1,label=7252] ... cost_per_hour_after_soft_end_time
//                 is forbidden if there are more than 1 time window
//
// `erroresDeValidacion` replica las reglas de timeWindows de la referencia de la
// API (ShipmentModel, VisitRequest, TimeWindow). Los tests de abajo arman el
// request con las franjas reales de esos clientes y exigen que no haya errores.
import { assert, assertEquals, assertRejects } from "std/assert/mod.ts";
import { navegarTramo } from "../optimizar-ruta/navegar-tramo.ts";
import {
  hastaCuando,
  plazoOptimizeTours,
  PLAZO_ROUTES_MS,
  PLAZO_TOKEN_MS,
  plazoRestante,
} from "../optimizar-ruta/plazos.ts";
import {
  construirModeloSingle,
  hhmmDesdeIso,
  optimizeTours,
  optimizeToursMulti,
  optimizeToursMultiPorBarridas,
  optimizeToursPorBarridas,
  type OptimizeToursResponse,
  parseOptimizeTours,
} from "../optimizar-ruta/route-optimization.ts";
import { _resetTokenCache } from "../optimizar-ruta/sa-auth.ts";
import type { PedidoRuta } from "../optimizar-ruta/tramos.ts";

const DEPOSITO = { latitude: -26.8241, longitude: -65.2226 };
const FECHA = "2026-10-10";

function pedido(id: number, lat = -26.8, lng = -65.2): PedidoRuta {
  return { pedido_id: String(id), cliente_nombre: `Cliente ${id}`, latitud: lat, longitud: lng };
}

// deno-lint-ignore no-explicit-any
type Modelo = any;

/**
 * Las reglas de ventanas que Google valida antes de optimizar:
 *  - todo tiempo de una ventana cae dentro de [globalStartTime, globalEndTime];
 *  - `softEndTime` / `costPerHourAfterSoftEndTime` solo con UNA ventana;
 *  - varias ventanas van en orden creciente, disjuntas y NO adyacentes (una
 *    `endTime` sin especificar vale `globalEndTime`).
 * Los mensajes imitan los de la API para que el fallo se lea igual que el log.
 */
function erroresDeValidacion(model: Modelo): string[] {
  const errores: string[] = [];
  const gIni = Date.parse(model.globalStartTime);
  const gFin = Date.parse(model.globalEndTime);
  const fuera = (iso: string) => {
    const t = Date.parse(iso);
    return !(t >= gIni && t <= gFin);
  };

  model.shipments.forEach((s: Modelo, i: number) => {
    s.deliveries.forEach((d: Modelo, j: number) => {
      const tws: Modelo[] = d.timeWindows ?? [];
      const ruta = `shipments[${i},label=${s.label}].deliveries[${j}]`;
      tws.forEach((tw, k) => {
        for (const campo of ["startTime", "endTime", "softStartTime", "softEndTime"]) {
          if (tw[campo] != null && fuera(tw[campo])) {
            errores.push(
              `${ruta}.time_windows[${k}].${campo}: outside global time window (${tw[campo]})`,
            );
          }
        }
        if (tws.length > 1 && (tw.softEndTime != null || tw.costPerHourAfterSoftEndTime != null)) {
          errores.push(
            `${ruta}.time_windows[${k}]: cost_per_hour_after_soft_end_time is forbidden if there are more than 1 time window`,
          );
        }
      });
      for (let k = 0; k < tws.length - 1; k++) {
        const fin = Date.parse(tws[k].endTime ?? model.globalEndTime);
        const ini = Date.parse(tws[k + 1].startTime ?? model.globalStartTime);
        if (!(fin < ini)) {
          errores.push(`${ruta}.time_windows[${k + 1}]: not disjoint, adjacent or out of order`);
        }
      }
    });
  });

  model.vehicles.forEach((v: Modelo, i: number) => {
    for (const tw of v.startTimeWindows ?? []) {
      for (const campo of ["startTime", "endTime"]) {
        if (tw[campo] != null && fuera(tw[campo])) {
          errores.push(
            `vehicles[${i}].start_time_windows.${campo}: outside global time window (${tw[campo]})`,
          );
        }
      }
    }
  });

  return errores;
}

const ventanasDel = (m: Modelo, i = 0) => m.shipments[i].deliveries[0].timeWindows;

// === Casos de los logs ===

Deno.test("caso 7284: el cliente que abre antes de la salida no rompe el request", () => {
  // Abre 07:00 y el camión sale 08:00. La ventana se manda entera: llegar antes
  // de las 08:00 es imposible igual, lo fija el arranque del vehículo.
  const m: Modelo = construirModeloSingle(DEPOSITO, [pedido(7284)], DEPOSITO, {
    fecha: FECHA,
    horaInicio: "08:00",
    ventanas: [{ pedido_id: "7284", franjas: [{ inicio: "07:00", fin: "13:30" }] }],
  });
  assertEquals(erroresDeValidacion(m), []);
  assertEquals(ventanasDel(m)[0].startTime, `${FECHA}T07:00:00-03:00`);
  assertEquals(m.vehicles[0].startTimeWindows[0].startTime, `${FECHA}T08:00:00-03:00`);
});

Deno.test("caso 7475: la barrida que arranca a media mañana acepta al cliente de corrido", () => {
  // 08:00-23:00 cae en la barrida 5, que arranca cuando terminaron las otras.
  const m: Modelo = construirModeloSingle(DEPOSITO, [pedido(7475)], DEPOSITO, {
    fecha: FECHA,
    horaInicio: "11:30",
    horaFinJornada: "18:00",
    ventanas: [{ pedido_id: "7475", franjas: [{ inicio: "08:00", fin: "23:00" }] }],
  });
  assertEquals(erroresDeValidacion(m), []);
  assertEquals(m.vehicles[0].startTimeWindows[0].startTime, `${FECHA}T11:30:00-03:00`);
});

Deno.test("caso 7252: el horario cortado no lleva multa por atraso en ninguna ventana", () => {
  // Decisión del dueño: las franjas anteriores cierran duro (no se entrega en la
  // siesta) y la última abre duro y queda abierta hasta el fin del día.
  const m: Modelo = construirModeloSingle(DEPOSITO, [pedido(7252)], DEPOSITO, {
    fecha: FECHA,
    horaInicio: "08:00",
    horaFinJornada: "18:00",
    ventanas: [{
      pedido_id: "7252",
      franjas: [{ inicio: "08:30", fin: "14:00" }, { inicio: "17:00", fin: "21:00" }],
    }],
  });
  assertEquals(erroresDeValidacion(m), []);
  assertEquals(ventanasDel(m), [
    { startTime: `${FECHA}T08:30:00-03:00`, endTime: `${FECHA}T14:00:00-03:00` },
    { startTime: `${FECHA}T17:00:00-03:00` },
  ]);
});

Deno.test("una sola franja conserva el cierre blando con multa", () => {
  const m: Modelo = construirModeloSingle(DEPOSITO, [pedido(1)], DEPOSITO, {
    fecha: FECHA,
    horaInicio: "08:00",
    ventanas: [{ pedido_id: "1", franjas: [{ inicio: "09:00", fin: "13:00" }] }],
  });
  assertEquals(erroresDeValidacion(m), []);
  const [tw] = ventanasDel(m);
  assertEquals(tw.startTime, `${FECHA}T09:00:00-03:00`);
  assertEquals(tw.softEndTime, `${FECHA}T13:00:00-03:00`);
  assertEquals(tw.costPerHourAfterSoftEndTime > 0, true);
  assertEquals(tw.endTime, undefined);
});

// === Franjas que el editor permite y la API no ===

Deno.test("dos franjas pegadas se fusionan en una (la API rechaza las adyacentes)", () => {
  // validarFranjas (src/utils/horariosCliente.ts) acepta 08-13 y 13-20.
  const m: Modelo = construirModeloSingle(DEPOSITO, [pedido(1)], DEPOSITO, {
    fecha: FECHA,
    horaInicio: "08:00",
    ventanas: [{
      pedido_id: "1",
      franjas: [{ inicio: "08:00", fin: "13:00" }, { inicio: "13:00", fin: "20:00" }],
    }],
  });
  assertEquals(erroresDeValidacion(m), []);
  const tws = ventanasDel(m);
  assertEquals(tws.length, 1);
  assertEquals(tws[0].startTime, `${FECHA}T08:00:00-03:00`);
  assertEquals(tws[0].softEndTime, `${FECHA}T20:00:00-03:00`);
});

Deno.test("las franjas desordenadas se mandan en orden creciente", () => {
  const m: Modelo = construirModeloSingle(DEPOSITO, [pedido(1)], DEPOSITO, {
    fecha: FECHA,
    horaInicio: "08:00",
    horaFinJornada: "18:00",
    ventanas: [{
      pedido_id: "1",
      franjas: [{ inicio: "17:00", fin: "21:00" }, { inicio: "08:30", fin: "14:00" }],
    }],
  });
  assertEquals(erroresDeValidacion(m), []);
  assertEquals(ventanasDel(m)[0].startTime, `${FECHA}T08:30:00-03:00`);
  assertEquals(ventanasDel(m)[1].startTime, `${FECHA}T17:00:00-03:00`);
});

Deno.test("las franjas que se pisan se fusionan", () => {
  // Las etiquetas viejas 'Mañana (08 a 13)' y 'Mediodía (12 a 16)' se pisan.
  const m: Modelo = construirModeloSingle(DEPOSITO, [pedido(1)], DEPOSITO, {
    fecha: FECHA,
    horaInicio: "08:00",
    ventanas: [{
      pedido_id: "1",
      franjas: [{ inicio: "08:00", fin: "13:00" }, { inicio: "12:00", fin: "16:00" }],
    }],
  });
  assertEquals(erroresDeValidacion(m), []);
  const tws = ventanasDel(m);
  assertEquals(tws.length, 1);
  assertEquals(tws[0].softEndTime, `${FECHA}T16:00:00-03:00`);
});

// === Horas de la respuesta: Google las devuelve en UTC ===

Deno.test("hhmmDesdeIso convierte a hora argentina los timestamps UTC de la API", () => {
  // La API devuelve los Timestamp "Z-normalized" aunque el request vaya en -03:00.
  assertEquals(hhmmDesdeIso("2026-10-10T14:30:00Z"), "11:30");
  assertEquals(hhmmDesdeIso("2026-10-10T11:00:00.123456789Z"), "08:00");
  assertEquals(hhmmDesdeIso("2026-10-11T02:59:59Z"), "23:59");
  // Con offset explícito sigue andando.
  assertEquals(hhmmDesdeIso("2026-10-10T12:34:56-03:00"), "12:34");
});

Deno.test("parseOptimizeTours lee la hora estimada y la de fin en hora argentina", () => {
  const ruta = parseOptimizeTours({
    routes: [{
      visits: [{ shipmentLabel: "1", startTime: "2026-10-10T11:12:00Z" }],
      metrics: {},
      vehicleEndTime: "2026-10-10T15:45:00Z",
    }],
  }, [pedido(1)]);
  assertEquals(ruta.ordenOptimizado[0].hora_estimada, "08:12");
  assertEquals(ruta.horaFin, "12:45");
});

// === Punta a punta: lo que de verdad sale hacia Google ===

/** Service account de mentira con una clave RSA real (el token se firma igual). */
async function saDePrueba(): Promise<string> {
  const par = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", par.privateKey));
  let bin = "";
  for (const b of pkcs8) bin += String.fromCharCode(b);
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(bin)}\n-----END PRIVATE KEY-----\n`;
  return JSON.stringify({
    client_email: "test@test.iam.gserviceaccount.com",
    private_key: pem,
    project_id: "test",
  });
}

/**
 * Intercepta fetch: el token OAuth y cada optimizeTours. Guarda los modelos que
 * se mandaron y contesta con `responder(modelo)`.
 */
function interceptarGoogle(responder: (model: Modelo) => OptimizeToursResponse) {
  const original = globalThis.fetch;
  const modelos: Modelo[] = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("oauth2.googleapis.com")) {
      return Promise.resolve(Response.json({ access_token: "tok", expires_in: 3600 }));
    }
    const model = JSON.parse(String(init?.body)).model;
    modelos.push(model);
    return Promise.resolve(Response.json(responder(model)));
  }) as typeof fetch;
  return { modelos, restore: () => (globalThis.fetch = original) };
}

Deno.test("barridas encadenadas: cada request pasa la validación y arranca a la hora real", async () => {
  _resetTokenCache();
  const sa = await saDePrueba();
  // La barrida 1 termina 11:30 ART, que Google devuelve como 14:30Z.
  const google = interceptarGoogle((model) => ({
    routes: [{
      visits: model.shipments.map((s: Modelo) => ({
        shipmentLabel: s.label,
        startTime: "2026-10-10T12:00:00Z",
      })),
      metrics: { travelDistanceMeters: 1000, totalDuration: "600s" },
      vehicleEndTime: "2026-10-10T14:30:00Z",
    }],
  }));
  try {
    const ruta = await optimizeToursPorBarridas(
      sa,
      DEPOSITO,
      [{ ...pedido(7284), barrida: 2 }, { ...pedido(7475), barrida: 5 }],
      DEPOSITO,
      {
        fecha: FECHA,
        horaInicio: "08:00",
        horaFinJornada: "18:00",
        ventanas: [
          { pedido_id: "7284", franjas: [{ inicio: "07:00", fin: "13:30" }] },
          { pedido_id: "7475", franjas: [{ inicio: "08:00", fin: "23:00" }] },
        ],
      },
    );
    assertEquals(google.modelos.length, 2);
    assertEquals(google.modelos.map(erroresDeValidacion), [[], []]);
    // La barrida 5 sale cuando terminó la 2: 11:30, no 14:30.
    assertEquals(
      google.modelos[1].vehicles[0].startTimeWindows[0].startTime,
      `${FECHA}T11:30:00-03:00`,
    );
    assertEquals(ruta.ordenOptimizado[0].hora_estimada, "09:00");
  } finally {
    google.restore();
  }
});

Deno.test("split multi-repartidor con barridas: los requests pasan la validación", async () => {
  _resetTokenCache();
  const sa = await saDePrueba();
  const google = interceptarGoogle((model) => ({
    routes: model.vehicles.map((v: Modelo, idx: number) => ({
      vehicleLabel: v.label,
      visits: idx === 0
        ? model.shipments.map((s: Modelo) => ({
          shipmentLabel: s.label,
          startTime: "2026-10-10T12:00:00Z",
        }))
        : [],
      metrics: {},
      vehicleEndTime: "2026-10-10T14:30:00Z",
    })),
  }));
  try {
    await optimizeToursMultiPorBarridas(
      sa,
      DEPOSITO,
      [
        { ...pedido(7284), barrida: 2 },
        { ...pedido(7252), barrida: 3 },
        { ...pedido(7475), barrida: 5 },
      ],
      DEPOSITO,
      {
        fecha: FECHA,
        horaInicio: "08:00",
        horaFinJornada: "18:00",
        ventanas: [
          { pedido_id: "7284", franjas: [{ inicio: "07:00", fin: "13:30" }] },
          {
            pedido_id: "7252",
            franjas: [{ inicio: "08:30", fin: "14:00" }, { inicio: "17:00", fin: "21:00" }],
          },
          { pedido_id: "7475", franjas: [{ inicio: "08:00", fin: "23:00" }] },
        ],
      },
      [{ transportista_id: "a" }, { transportista_id: "b" }],
    );
    assertEquals(google.modelos.length, 3);
    assertEquals(google.modelos.map(erroresDeValidacion), [[], [], []]);
    // El chofer "a" encadena: arranca a las 11:30 ART, no a las 14:30.
    assertEquals(
      google.modelos[1].vehicles[0].startTimeWindows[0].startTime,
      `${FECHA}T11:30:00-03:00`,
    );
  } finally {
    google.restore();
  }
});

// --- El límite de tiempo de cada llamada ---
//
// 03-5 (auditoría de punta a punta, 22/12): las llamadas a Google de optimizar-ruta no
// tenían límite de tiempo. Con Google colgado la función esperaba hasta que la cortaba la
// plataforma, el segundo servicio (computeRoutes) no llegaba a probarse y la pantalla
// quedaba en «Optimizando…». El límite es por llamada, no del total: una ruta por barridas
// encadena varias.

/**
 * Google de mentira: `contesta(url, n)` da la respuesta, o null si esa llamada se cuelga. La
 * colgada sólo termina si quien llama le puso un límite. El reloj está adelantado: los
 * plazos vencen enseguida, y quedan anotados los que se pidieron.
 */
function googleQueSeCuelga(contesta: (url: string, n: number) => unknown) {
  const fetchOriginal = globalThis.fetch;
  const timeoutOriginal = AbortSignal.timeout;
  const plazos: number[] = [];
  // El tipo de setTimeout cambia según la versión de Deno (acá un número, en el CI un Timeout).
  const relojes: ReturnType<typeof setTimeout>[] = [];
  let n = 0;
  AbortSignal.timeout = (ms: number) => {
    plazos.push(ms);
    const c = new AbortController();
    relojes.push(
      setTimeout(() => c.abort(new DOMException("Signal timed out.", "TimeoutError")), 5),
    );
    return c.signal;
  };
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const respuesta = contesta(String(input instanceof Request ? input.url : input), n++);
    if (respuesta) return Promise.resolve(Response.json(respuesta));
    return new Promise<Response>((_, reject) => {
      const s = init?.signal;
      if (!s) return reject(new Error("llamada a Google sin límite de tiempo"));
      s.addEventListener("abort", () => reject(s.reason));
    });
  }) as typeof fetch;
  return {
    plazos,
    llamadas: () => n,
    restore: () => {
      relojes.forEach((r) => clearTimeout(r));
      globalThis.fetch = fetchOriginal;
      AbortSignal.timeout = timeoutOriginal;
    },
  };
}

const TOKEN = { access_token: "tok", expires_in: 3600 };
const esToken = (url: string) => url.includes("oauth2.googleapis.com");

Deno.test("optimizeTours colgado: la llamada corta por su límite", async () => {
  _resetTokenCache();
  const sa = await saDePrueba();
  const g = googleQueSeCuelga((url) => esToken(url) ? TOKEN : null);
  try {
    const err = await assertRejects(() => optimizeTours(sa, DEPOSITO, [pedido(1)]));
    assertEquals((err as Error).name, "TimeoutError");
    assertEquals(g.plazos.at(-1), 20_000);
  } finally {
    g.restore();
  }
});

Deno.test("optimizeToursMulti colgado: la llamada corta por su límite", async () => {
  _resetTokenCache();
  const sa = await saDePrueba();
  const g = googleQueSeCuelga((url) => esToken(url) ? TOKEN : null);
  try {
    const err = await assertRejects(() =>
      optimizeToursMulti(sa, DEPOSITO, [pedido(1)], DEPOSITO, {}, [
        { transportista_id: "a" },
        { transportista_id: "b" },
      ])
    );
    assertEquals((err as Error).name, "TimeoutError");
    assertEquals(g.plazos.at(-1), 20_000);
  } finally {
    g.restore();
  }
});

// La tabla de Google: hasta 20 s con ventanas estrictas de 9 a 32 envíos, de 30 a 60 s de 33 a 100.
Deno.test("el límite de optimizeTours sigue la cantidad de paradas de la llamada", async () => {
  assertEquals([1, 32, 33, 200].map(plazoOptimizeTours), [20_000, 20_000, 45_000, 45_000]);

  _resetTokenCache();
  const sa = await saDePrueba();
  const g = googleQueSeCuelga((url) => esToken(url) ? TOKEN : { routes: [{ visits: [], metrics: {} }] });
  const tanda = (n: number, desde: number) => Array.from({ length: n }, (_, i) => pedido(desde + i));
  try {
    await optimizeTours(sa, DEPOSITO, tanda(33, 1));
    await optimizeToursMulti(sa, DEPOSITO, tanda(33, 1), DEPOSITO, {}, [{ transportista_id: "a" }]);
    // Por barridas cuenta cada una por separado, no la ruta entera.
    await optimizeToursPorBarridas(sa, DEPOSITO, [
      ...tanda(20, 1).map((p) => ({ ...p, barrida: 1 as const })),
      ...tanda(33, 100).map((p) => ({ ...p, barrida: 2 as const })),
    ]);
    assertEquals(g.plazos, [PLAZO_TOKEN_MS, 45_000, 45_000, 20_000, 45_000]);
  } finally {
    g.restore();
  }
});

Deno.test("cerca del corte de la plataforma, la llamada recibe sólo lo que queda", async () => {
  assertEquals(plazoRestante(45_000, undefined), 45_000);
  assertEquals(plazoRestante(45_000, 130_000, 100_000), 30_000);
  assertEquals(plazoRestante(45_000, 100_000, 130_000), 0);

  _resetTokenCache();
  const sa = await saDePrueba();
  const g = googleQueSeCuelga((url) => esToken(url) ? TOKEN : null);
  try {
    const vencido = Date.now() - 1;
    await assertRejects(() => optimizeToursPorBarridas(sa, DEPOSITO, [{ ...pedido(1), barrida: 1 }], DEPOSITO, { hasta: vencido }));
    await assertRejects(() =>
      optimizeToursMultiPorBarridas(sa, DEPOSITO, [{ ...pedido(1), barrida: 1 }], DEPOSITO, { hasta: vencido }, [
        { transportista_id: "a" },
      ])
    );
    assertEquals(g.plazos, [PLAZO_TOKEN_MS, 0, 0]);
  } finally {
    g.restore();
  }
});

Deno.test("el token de Google colgado: también corta", async () => {
  _resetTokenCache();
  const sa = await saDePrueba();
  const g = googleQueSeCuelga(() => null);
  try {
    const err = await assertRejects(() => optimizeTours(sa, DEPOSITO, [pedido(1)]));
    assertEquals((err as Error).name, "TimeoutError");
    assertEquals(g.plazos, [PLAZO_TOKEN_MS]);
  } finally {
    g.restore();
  }
});

Deno.test("navegar un tramo colgado: corta por su límite", async () => {
  const g = googleQueSeCuelga(() => null);
  try {
    const err = await assertRejects(() => navegarTramo("clave", DEPOSITO, DEPOSITO));
    assertEquals((err as Error).name, "TimeoutError");
    assertEquals(g.plazos, [PLAZO_ROUTES_MS]);
  } finally {
    g.restore();
  }
});

Deno.test("el límite es por llamada: cada barrida estrena el suyo", async () => {
  _resetTokenCache();
  const sa = await saDePrueba();
  const g = googleQueSeCuelga((url) => esToken(url) ? TOKEN : { routes: [{ visits: [], metrics: {} }] });
  try {
    await optimizeToursPorBarridas(sa, DEPOSITO, [
      { ...pedido(1), barrida: 1 },
      { ...pedido(2), barrida: 2 },
      { ...pedido(3), barrida: 5 },
    ]);
    assertEquals(g.llamadas(), 4); // el token y tres barridas
    assertEquals(g.plazos, [PLAZO_TOKEN_MS, ...Array(3).fill(20_000)]);
  } finally {
    g.restore();
  }
});

// index.ts levanta el servidor al importarse, así que su llamada a Routes se mira en el
// código: ninguna llamada a Google de la función sale sin límite.
Deno.test("ninguna llamada a Google de la función sale sin límite de tiempo", async () => {
  const dir = new URL("../optimizar-ruta/", import.meta.url);
  let llamadas = 0;
  for await (const f of Deno.readDir(dir)) {
    if (!f.name.endsWith(".ts")) continue;
    const src = await Deno.readTextFile(new URL(f.name, dir));
    for (const parte of src.split(/\bawait fetch\(/).slice(1)) {
      llamadas++;
      const llamada = parte.slice(0, parte.search(/\n\s*\);|\n\s*\}\);/));
      assert(
        llamada.includes("signal: AbortSignal.timeout("),
        `${f.name}: una llamada a Google sin límite de tiempo`,
      );
    }
  }
  assertEquals(llamadas, 5);
});

// La plataforma corta un request sin respuesta a los 150 s y la pantalla deja de esperar a los
// 160. Una barrida va detrás de la otra, así que sin un tope de la suma cinco lentas pasaban de
// 200 s sin que ninguna se cortara.
Deno.test("la suma entra antes del corte de la plataforma, con lugar para el segundo servicio", () => {
  const h = hastaCuando(0);
  assert(h.todo <= 140_000, "queda margen para contestar antes de los 150 s");
  assert(h.todo - h.primerServicio >= 4 * PLAZO_ROUTES_MS, "el segundo servicio llega a intentarse");
  // El token y dos barridas grandes, las dos al límite, entran enteras en el primer servicio.
  assert(PLAZO_TOKEN_MS + 2 * plazoOptimizeTours(33) <= h.primerServicio);
});

Deno.test("index.ts le pone el tope a los dos servicios", async () => {
  const src = await Deno.readTextFile(new URL("../optimizar-ruta/index.ts", import.meta.url));
  const veces = (re: RegExp) => (src.match(re) ?? []).length;
  // El primero: con y sin barridas. Dividir no tiene segundo servicio: usa todo el tiempo.
  assertEquals(veces(/hasta: tiempos\.primerServicio/g), 2);
  assertEquals(veces(/hasta: tiempos\.todo/g), 1);
  assertEquals(veces(/await viaComputeRoutes\w*\(apiKey, deposito, \w+, destino, tiempos\.todo\)/g), 4);
});

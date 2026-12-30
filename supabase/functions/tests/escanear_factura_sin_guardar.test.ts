// La foto de la factura no queda guardada (decisión del dueño). Sin red: Gemini y el depósito de fotos son de mentira.
// Contrato: el archivo puede venir en el cuerpo del pedido (app nueva) y no toca el depósito; si viene {path}
// (app sin actualizar) la función lo baja, lo lee y lo borra siempre con `borrar(objeto)`.
import { assertEquals } from "std/assert/mod.ts";
import { crearCors, crearHandler, type EscanearDeps } from "../escanear-factura/handler.ts";
import { MAX_BYTES_FACTURA } from "../escanear-factura/ruta.ts";

const UUID = "0b7c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d";
const PROPIA = `1/${UUID}.pdf`;
const PDF = new TextEncoder().encode("%PDF-1.7\n...contenido...");
const FACTURA = { tipoComprobante: "A", puntoVenta: "1", numero: "1", fechaEmision: "2026-12-01", proveedor: { nombre: "Prov", cuit: null },
  items: [{ codigo: "X", descripcion: "Cola", cantidad: 10, precioUnitarioNeto: 1000, bonificacionPct: 0, importeNeto: 10000, alicuotaIva: 21, legible: true }],
  pie: { netoGravado: 10000, iva: [{ alicuota: 21, monto: 2100 }], total: 12100 }, confianza: 0.9 };
const gemini = (texto: string) => ({ candidates: [{ content: { role: "model", parts: [{ text: texto }] }, finishReason: "STOP" }] });

/** Un depósito de fotos de mentira: la recién subida y una vieja de las que no se tocan. */
function armar(over: Record<string, unknown> = {}, archivo: Uint8Array = PDF) {
  const deposito = new Map<string, Uint8Array>([[PROPIA, archivo], ["1/vieja.jpg", PDF], [`2/${UUID}.pdf`, PDF]]);
  const usos = { bajadas: 0, lecturas: 0 };
  const deps = {
    autorizar: () => Promise.resolve({ ok: true, userId: "u1", rol: "encargado", sucursalId: 1 }),
    descargar: (o: string) => { usos.bajadas++; return Promise.resolve(deposito.get(o) ?? null); },
    borrar: (o: string) => { deposito.delete(o); return Promise.resolve(); },
    generar: () => { usos.lecturas++; return Promise.resolve(gemini(JSON.stringify(FACTURA))); },
    geminiConfigurado: true, modelo: "gemini-test", cors: crearCors("https://app.ejemplo.com"), problemaCors: null,
    consumirCupo: () => Promise.resolve({ ok: true }), registrarCosto: () => Promise.resolve(), ...over,
  } as unknown as EscanearDeps;
  return { deps, deposito, usos };
}
async function pedir(deps: EscanearDeps, body: BodyInit, tipo: string) {
  const original = console.error; console.error = () => {};
  try {
    const r = await crearHandler(deps)(new Request("https://fn.local/x", { method: "POST", headers: { Authorization: "Bearer x", "Content-Type": tipo }, body }));
    return { status: r.status, json: await r.json() };
  } finally { console.error = original; }
}
const conRuta = (deps: EscanearDeps, path = PROPIA) => pedir(deps, JSON.stringify({ path }), "application/json");
const conArchivo = (deps: EscanearDeps, b: Uint8Array = PDF, tipo = "application/pdf") => pedir(deps, b as unknown as BodyInit, tipo);

Deno.test("C-10 app nueva: lee la factura que viene en el pedido, sin tocar el depósito", async () => {
  const { deps, deposito, usos } = armar();
  const r = await conArchivo(deps);
  assertEquals([r.status, r.json.success, r.json.data?.pie?.total], [200, true, 12100]);
  assertEquals([usos.bajadas, usos.lecturas, deposito.size], [0, 1, 3]);
});
Deno.test("C-11 app nueva: vacío, muy grande o que no es foto ni PDF se rechaza con su motivo, sin gastar una lectura", async () => {
  const grande = new Uint8Array(MAX_BYTES_FACTURA + 1); grande.set(PDF);
  const { deps, usos } = armar();
  const e = [await conArchivo(deps, new Uint8Array(), "application/pdf"), await conArchivo(deps, grande), await conArchivo(deps, new TextEncoder().encode("MZ"), "image/jpeg")];
  assertEquals([e.map((x) => x.status), usos.lecturas], [[400, 413, 415], 0]);
});
Deno.test("C-12 app nueva: sin permiso o sin cupo no lee nada", async () => {
  const a = armar({ autorizar: () => Promise.resolve({ ok: false, status: 403, mensaje: "no" }) });
  const b = armar({ consumirCupo: () => Promise.resolve({ ok: false, motivo: "por_dia" }) });
  assertEquals([(await conArchivo(a.deps)).status, (await conArchivo(b.deps)).status, a.usos.lecturas + b.usos.lecturas], [403, 429, 0]);
});
Deno.test("C-13 app sin actualizar: lee igual que siempre y la foto queda borrada; las otras no se tocan", async () => {
  const { deps, deposito } = armar();
  const r = await conRuta(deps);
  assertEquals([r.status, r.json.success], [200, true]);
  assertEquals([...deposito.keys()], ["1/vieja.jpg", `2/${UUID}.pdf`]);
});
const fallas: Array<[string, Record<string, unknown>, Uint8Array, number]> = [
  ["el lector no responde", { generar: () => Promise.reject(new Error("caído")) }, PDF, 502],
  ["no era una factura", { generar: () => Promise.resolve(gemini('{"items":[],"pie":{"total":null}}')) }, PDF, 422],
  ["la respuesta viene rota", { generar: () => Promise.resolve(gemini("no json")) }, PDF, 502],
  ["no es foto ni PDF", {}, new TextEncoder().encode("MZ"), 415],
  ["está vacío", {}, new Uint8Array(), 400],
  ["se quedó sin cupo", { consumirCupo: () => Promise.resolve({ ok: false, motivo: "por_dia" }) }, PDF, 429],
  ["el lector no está configurado", { geminiConfigurado: false }, PDF, 503],
  ["no se pudo bajar", { descargar: () => Promise.reject(new Error("red")) }, PDF, 502],
];
for (const [nombre, over, archivo, status] of fallas) {
  Deno.test(`C-14 app sin actualizar: si falla (${nombre}) la foto también se borra`, async () => {
    const { deps, deposito } = armar(over, archivo);
    assertEquals([(await conRuta(deps)).status, deposito.has(PROPIA), deposito.size], [status, false, 2]);
  });
}
Deno.test("C-15 app sin actualizar: la ruta de otra sucursal se rechaza y no se borra nada", async () => {
  const { deps, deposito } = armar();
  assertEquals([(await conRuta(deps, `2/${UUID}.pdf`)).status, deposito.size], [403, 3]);
});
Deno.test("C-16 app sin actualizar: si no se puede borrar, la lectura igual llega", async () => {
  let intentos = 0;
  const { deps } = armar({ borrar: () => { intentos++; return Promise.reject(new Error("storage")); } });
  const r = await conRuta(deps);
  assertEquals([r.status, r.json.success, intentos], [200, true, 1]);
});

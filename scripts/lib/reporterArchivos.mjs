/** Reporter de vitest: deja en `INFORME_TESTS` qué archivos había que correr y cómo terminó cada uno. */
import { writeFileSync } from 'node:fs'

const normal = (ruta) => ruta.replaceAll('\\', '/')

export default class ReporterArchivos {
  archivos = []

  onTestRunStart(especificaciones) {
    this.archivos = [...new Set(especificaciones.map((e) => normal(e.moduleId)))]
  }

  onTestRunEnd(modulos, errores, motivo) {
    writeFileSync(process.env.INFORME_TESTS, JSON.stringify({
      motivo,
      archivos: this.archivos,
      estados: Object.fromEntries(modulos.map((m) => [normal(m.moduleId), m.state()])),
      erroresSueltos: errores.map((e) => ({
        archivo: e.VITEST_TEST_PATH ? normal(e.VITEST_TEST_PATH) : null,
        mensaje: String(e.message ?? e),
      })),
    }))
  }
}

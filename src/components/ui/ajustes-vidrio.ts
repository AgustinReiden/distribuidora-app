import { CURSOR } from '../liquid-glass/engine'

/**
 * Ajustes del vidrio para toda la app. La luz que sigue al cursor queda apagada:
 * con ella, cada movimiento del mouse redibuja todas las superficies de vidrio de
 * la pantalla, y ese trabajo caía en el mismo cuadro en que un clic abre un
 * diálogo. El vidrio conserva el relieve, el inflado al presionar y el tirón.
 */
CURSOR.on = false

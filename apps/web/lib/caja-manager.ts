import { dbLocal, type CajaLocal } from './db-local';
import { encolar } from './cola-sync';
import { supabase } from './supabase';

export interface TotalesDia {
  cantidadVentas: number;
  total: number;
  efectivo: number;
  efectivoEsperado: number;
  billetera: number;
  posnet: number;
  ctaCte: number;
  egresos: number;
  ingresos: number;
}

export interface DeclaracionCierre {
  efectivoFinal: number;
  billeteraFinal: number;
  posnetFinal: number;
  notas: string;
}

/**
 * La fecha de HOY en hora local, no en UTC.
 *
 * toISOString() siempre convierte a UTC: en Argentina (UTC-3), una
 * caja abierta a las 21:30 del martes quedaría registrada como
 * miércoles.
 */
function fechaLocalHoy(): string {
  const d = new Date();
  const anio = d.getFullYear();
  const mes = String(d.getMonth() + 1).padStart(2, '0');
  const dia = String(d.getDate()).padStart(2, '0');
  return `${anio}-${mes}-${dia}`;
}

/**
 * Supabase devuelve sus errores como objetos planos, no como Error de
 * JavaScript. Los modales solo muestran el mensaje real si reciben un
 * Error; con el objeto crudo caían al texto genérico.
 */
function errorLegible(error: { message?: string; code?: string }): Error {
  if (error.code === '23503') {
    return new Error(
      'La caja todavía no se sincronizó con el servidor. Esperá unos segundos y probá de nuevo.',
    );
  }
  return new Error(error.message || 'Error desconocido del servidor');
}

// ====================================================================
// Apertura
// ====================================================================

export async function abrirCaja(
  vendedorId: string,
  sucursalId: string,
  efectivoInicial: number,
): Promise<CajaLocal> {
  const fecha = fechaLocalHoy();

  const existente = await dbLocal.cajas
    .where('[vendedorId+fecha]')
    .equals([vendedorId, fecha])
    .first();

  if (existente && existente.estado === 'abierta') return existente;

  const caja: CajaLocal = {
    id: crypto.randomUUID(),
    vendedorId,
    sucursalId,
    fecha,
    estado: 'abierta',
    efectivoInicial,
    efectivoFinal: null,
    billeteraFinal: null,
    posnetFinal: null,
    totalVentas: null,
    totalEfectivo: null,
    totalBilletera: null,
    totalPosnet: null,
    diferencia: null,
    notas: null,
    abiertaEn: new Date().toISOString(),
    closedAt: null,
    syncedAt: null,
  };

  await dbLocal.cajas.put(caja);
  await encolar('caja', caja);

  return caja;
}

/**
 * La caja abierta de HOY, y solo la de hoy.
 *
 * Antes devolvía la más vieja sin mirar la fecha, para que una caja
 * olvidada se pudiera cerrar al entrar. El efecto terminó siendo el
 * contrario: en el Kiosco quedó una caja del 14/10 marcada como
 * abierta en la base local del dispositivo —en el servidor figuraba
 * cerrada— y durante 17 días la app la adoptó como la caja del día.
 * Nunca pidió el fondo inicial, nunca creó una caja nueva, y
 * $3.856.900 en ventas quedaron sin arqueo.
 *
 * Las que quedaron sin cerrar se listan aparte con cajasSinCerrar() y
 * se muestran como un aviso, en vez de adoptarse en silencio.
 */
export async function cajaAbierta(vendedorId: string): Promise<CajaLocal | null> {
  const hoy = fechaLocalHoy();

  const deHoy = await dbLocal.cajas
    .where('[vendedorId+fecha]')
    .equals([vendedorId, hoy])
    .first();

  return deHoy && deHoy.estado === 'abierta' ? deHoy : null;
}

/** Cajas de días anteriores que quedaron abiertas. La más vieja primero. */
export async function cajasSinCerrar(vendedorId: string): Promise<CajaLocal[]> {
  const hoy = fechaLocalHoy();

  const abiertas = await dbLocal.cajas
    .where('vendedorId')
    .equals(vendedorId)
    .filter((c) => c.estado === 'abierta' && c.fecha < hoy)
    .toArray();

  return abiertas.sort((a, b) => a.fecha.localeCompare(b.fecha));
}

/**
 * Pone al día las cajas locales con lo que dice el servidor.
 *
 * Una caja cerrada desde otro dispositivo, o por un admin desde el
 * panel, seguía figurando abierta en este equipo para siempre: no
 * había nada que leyera ese estado de vuelta. Eso es lo que dejó la
 * caja fantasma del 14/10 dando vueltas casi un mes.
 *
 * Devuelve cuántas corrigió. Sin conexión no hace nada.
 */
export async function reconciliarCajasLocales(
  vendedorId: string,
): Promise<number> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;

  const abiertas = await dbLocal.cajas
    .where('vendedorId')
    .equals(vendedorId)
    .filter((c) => c.estado === 'abierta')
    .toArray();

  if (abiertas.length === 0) return 0;

  /*
   * Se busca por vendedor y fecha, no por id.
   *
   * registrar_caja, del lado del servidor, ubica la caja por
   * vendedor + fecha y conserva el id que esa fila ya tenía. Si este
   * equipo creó la caja con un id propio, el servidor actualizó la
   * suya y el id local quedó huérfano: buscar por id no devolvía
   * nada y la caja seguía figurando abierta acá para siempre.
   *
   * Le pasó a la caja de Elsa del 18/12: cerrada desde el panel el
   * día 20 y el equipo la seguía avisando el 26. Vendedor + fecha es
   * la misma clave que usa el servidor, así que la encuentra tenga
   * el id que tenga.
   */
  const fechas = [...new Set(abiertas.map((c) => c.fecha))];

  const { data, error } = await supabase
    .from('cajas_vendedor')
    .select('id, fecha, estado, efectivo_inicial')
    .eq('vendedor_id', vendedorId)
    .in('fecha', fechas);

  if (error || !data) return 0;

  const delServidor = new Map(
    (data as {
      id: string;
      fecha: string;
      estado: string;
      efectivo_inicial: number | string;
    }[]).map((f) => [f.fecha, f]),
  );

  let corregidas = 0;

  for (const local of abiertas) {
    const fila = delServidor.get(local.fecha);

    /*
     * Sin fila en el servidor, esa caja todavía no llegó. Se deja
     * abierta a propósito: puede tener ventas o movimientos
     * esperando en la cola, y cerrarla acá los dejaría colgados.
     */
    if (!fila) continue;

    const cambios: Partial<CajaLocal> = {};

    if (fila.estado === 'cerrada') {
      cambios.estado = 'cerrada';
    }

    /*
     * El fondo inicial también se toma del servidor.
     *
     * Valentina abrió la caja del 07/12 con 540.400.020.000 en vez de
     * 5.500. Corregirlo en la base no alcanzaba: el dispositivo cierra
     * con SU copia, así que el arqueo le habría dado un faltante
     * imposible. Para el registro de la caja manda el servidor.
     */
    const fondoServidor = Number(fila.efectivo_inicial);
    if (
      Number.isFinite(fondoServidor) &&
      Math.abs(fondoServidor - local.efectivoInicial) > 0.009
    ) {
      cambios.efectivoInicial = fondoServidor;
    }

    if (Object.keys(cambios).length > 0) {
      // Se actualiza por el id LOCAL. El del servidor puede ser otro
      // y cambiarlo acá dejaría sin dueño a los movimientos de caja
      // que todavía apuntan al viejo.
      await dbLocal.cajas.update(local.id, cambios);
      corregidas++;
    }
  }

  return corregidas;
}

// ====================================================================
// Movimientos: pago a proveedor, transferencias y retiros
// ====================================================================

export async function pagarProveedor(
  cajaId: string,
  monto: number,
  proveedorId: string,
  motivo?: string,
): Promise<void> {
  const { error } = await supabase.rpc('registrar_pago_proveedor', {
    p_caja_id: cajaId,
    p_monto: monto,
    p_proveedor_id: proveedorId,
    p_motivo: motivo || null,
  });
  if (error) throw errorLegible(error);
}

export async function transferirACaja(
  cajaOrigenId: string,
  cajaDestinoId: string,
  monto: number,
  motivo?: string,
): Promise<void> {
  const { error } = await supabase.rpc('registrar_transferencia_caja', {
    p_caja_origen_id: cajaOrigenId,
    p_caja_destino_id: cajaDestinoId,
    p_monto: monto,
    p_motivo: motivo || null,
  });
  if (error) throw errorLegible(error);
}

export async function retirarDeCaja(
  cajaId: string,
  monto: number,
  motivo: string,
): Promise<void> {
  const { error } = await supabase.rpc('registrar_retiro_caja', {
    p_caja_id: cajaId,
    p_monto: monto,
    p_motivo: motivo,
  });
  if (error) throw errorLegible(error);
}

export interface CajaAbierta {
  id: string;
  vendedor: string;
  sucursal: string;
  sucursalId: string;
}

export async function cajasAbiertas(): Promise<CajaAbierta[]> {
  const { data, error } = await supabase.rpc('cajas_abiertas');
  if (error) throw errorLegible(error);

  return (data ?? []).map((c: any) => ({
    id: c.id,
    vendedor: c.vendedor,
    sucursal: c.sucursal,
    sucursalId: c.sucursal_id,
  }));
}

async function movimientosDeCaja(
  cajaId: string,
): Promise<{ tipo: string; monto: number }[]> {
  const { data } = await supabase
    .from('movimientos_caja')
    .select('tipo, monto')
    .eq('caja_id', cajaId);

  return data ?? [];
}

// ====================================================================
// Totales de la caja
// ====================================================================

interface TotalesVentas {
  cantidadVentas: number;
  total: number;
  efectivo: number;
  billetera: number;
  posnet: number;
  ctaCte: number;
}

/**
 * Totales de ESTA caja, no de todo el día del vendedor. Si la misma
 * persona cerró otra caja más temprano ese día, sus ventas ya
 * quedaron contadas ahí y no se vuelven a sumar acá.
 *
 * Devuelve null si la caja todavía no llegó al servidor, para usar
 * el cálculo local como respaldo.
 */
async function totalesVentasDelServidor(
  cajaId: string,
): Promise<TotalesVentas | null> {
  const { data, error } = await supabase.rpc('totales_caja', {
    p_caja_id: cajaId,
  });

  if (error || !data || data.length === 0) return null;

  const r = data[0];
  return {
    cantidadVentas: Number(r.cantidad_ventas),
    total: Number(r.total_ventas),
    efectivo: Number(r.total_efectivo),
    posnet: Number(r.total_posnet),
    billetera: Number(r.total_billetera),
    ctaCte: Number(r.total_cta_cte),
  };
}

/**
 * Respaldo sin conexión. Cuenta solo las ventas hechas desde que se
 * abrió esta caja, no todas las del día: el dispositivo sí guarda la
 * hora de apertura, así que puede separar una caja de otra.
 */
async function totalesVentasLocal(caja: CajaLocal): Promise<TotalesVentas> {
  const desde = caja.abiertaEn ?? `${caja.fecha}T00:00:00`;

  const ventas = await dbLocal.ventas
    .where('fecha')
    .between(`${caja.fecha}T00:00:00`, `${caja.fecha}T23:59:59`)
    .filter((v) => v.vendedorId === caja.vendedorId && v.fecha >= desde)
    .toArray();

  let total = 0;
  let efectivo = 0;
  let billetera = 0;
  let posnet = 0;
  let ctaCte = 0;

  for (const v of ventas) {
    total += v.total;
    for (const p of v.pagos ?? []) {
      if (p.metodo === 'efectivo') efectivo += p.monto;
      if (p.metodo === 'billetera') billetera += p.monto;
      if (p.metodo === 'posnet') posnet += p.monto;
      if (p.metodo === 'cuenta_corriente') ctaCte += p.monto;
    }
  }

  return { cantidadVentas: ventas.length, total, efectivo, posnet, billetera, ctaCte };
}

export async function totalesDelDia(caja: CajaLocal): Promise<TotalesDia> {
  const delServidor = await totalesVentasDelServidor(caja.id);
  const ventas = delServidor ?? (await totalesVentasLocal(caja));

  let egresos = 0;
  let ingresos = 0;

  if (caja.id) {
    try {
      const movimientos = await movimientosDeCaja(caja.id);
      for (const m of movimientos) {
        if (
          m.tipo === 'pago_proveedor' ||
          m.tipo === 'transferencia_salida' ||
          m.tipo === 'retiro'
        ) {
          egresos += Number(m.monto);
        }
        if (m.tipo === 'transferencia_entrada') {
          ingresos += Number(m.monto);
        }
      }
    } catch {
      // Sin conexión no se pueden traer los movimientos del servidor.
    }
  }

  const r2 = (n: number) => Math.round(n * 100) / 100;

  return {
    cantidadVentas: ventas.cantidadVentas,
    total: r2(ventas.total),
    efectivo: r2(ventas.efectivo),
    efectivoEsperado: r2(caja.efectivoInicial + ventas.efectivo + ingresos - egresos),
    billetera: r2(ventas.billetera),
    posnet: r2(ventas.posnet),
    ctaCte: r2(ventas.ctaCte),
    egresos: r2(egresos),
    ingresos: r2(ingresos),
  };
}

// ====================================================================
// Cierre
// ====================================================================

export async function cerrarCaja(
  caja: CajaLocal,
  datos: DeclaracionCierre,
): Promise<CajaLocal> {
  const totales = await totalesDelDia(caja);

  const diferencia =
    Math.round((datos.efectivoFinal - totales.efectivoEsperado) * 100) / 100;

  const actualizada: CajaLocal = {
    ...caja,
    estado: 'cerrada',
    efectivoFinal: datos.efectivoFinal,
    billeteraFinal: datos.billeteraFinal,
    posnetFinal: datos.posnetFinal,
    totalVentas: totales.total,
    totalEfectivo: totales.efectivo,
    totalBilletera: totales.billetera,
    totalPosnet: totales.posnet,
    diferencia,
    notas: datos.notas || null,
    closedAt: new Date().toISOString(),
  };

  await dbLocal.cajas.put(actualizada);
  await encolar('caja', actualizada);

  return actualizada;
}

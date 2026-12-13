import Decimal from 'decimal.js';
import type { MargenTipo, ReglaRedondeo } from '../types';

export interface ParamsPrecio {
  costoUnitario: number;
  margenTipo: MargenTipo;
  margenValor: number;
  reglaRedondeo?: ReglaRedondeo;
}

export interface ResultadoPrecio {
  precioBase: number;
  redondeoAplicado: number;
  precioFinal: number;
}

export function calcularPrecio(p: ParamsPrecio): ResultadoPrecio {
  const costo = new Decimal(p.costoUnitario);
  const margen = new Decimal(p.margenValor);

  const base =
    p.margenTipo === 'porcentaje'
      ? costo.times(new Decimal(1).plus(margen.div(100)))
      : costo.plus(margen);

  const final = aplicarRedondeo(base, p.reglaRedondeo ?? 'al_peso');

  return {
    precioBase: base.toDecimalPlaces(2).toNumber(),
    redondeoAplicado: final.minus(base).toDecimalPlaces(2).toNumber(),
    precioFinal: final.toDecimalPlaces(2).toNumber(),
  };
}

function aplicarRedondeo(precio: Decimal, regla: ReglaRedondeo): Decimal {
  switch (regla) {
    case 'sin_redondeo':
      return precio.toDecimalPlaces(2);
    case 'al_peso':
      return precio.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
    case 'al_cincuenta':
      return precio.times(2).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).div(2);
    case 'a_la_decena':
      return precio.div(10).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).times(10);
    case 'a_la_centena':
      return precio.div(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).times(100);
  }
}

/**
 * Margen real entre el costo y el precio de venta.
 *
 * El costo que se carga en el sistema es NETO, sin IVA, porque el IVA
 * de la compra es crédito fiscal y no es un costo. El precio de venta,
 * en cambio, es el que paga el cliente: lleva el IVA adentro.
 *
 * Compararlos de frente infla el margen. Un artículo de $4.795,35 de
 * costo que se vende a $8.700 parecía dejar 81,43%, cuando en realidad
 * deja 49,94%: de esos $8.700, $1.509,92 son IVA que va a ARCA.
 *
 * Pasando la alícuota, el precio se lleva a neto antes de comparar.
 * Sin alícuota se mantiene el cálculo viejo, para no romper a quien
 * todavía no la pasa.
 */
export function calcularMargen(
  costo: number,
  precio: number,
  alicuotaIva?: number,
) {
  const c = new Decimal(costo);

  const iva = new Decimal(alicuotaIva ?? 0);
  const precioNeto = iva.isZero()
    ? new Decimal(precio)
    : new Decimal(precio).div(iva.div(100).plus(1));

  const absoluto = precioNeto.minus(c);

  return {
    absoluto: absoluto.toDecimalPlaces(2).toNumber(),
    porcentaje: c.isZero()
      ? 0
      : absoluto.div(c).times(100).toDecimalPlaces(2).toNumber(),
    /** Lo que queda del precio una vez descontado el IVA */
    precioNeto: precioNeto.toDecimalPlaces(2).toNumber(),
    /** El IVA contenido en el precio de venta */
    iva: new Decimal(precio).minus(precioNeto).toDecimalPlaces(2).toNumber(),
  };
}

/** Valida antes de guardar: evita cargar un artículo que se vende a pérdida */
export function validarPrecio(costo: number, precio: number, margenMinimo = 5) {
  if (precio <= costo) {
    return { valido: false, razon: 'El precio no puede ser menor o igual al costo' };
  }

  const { porcentaje } = calcularMargen(costo, precio);

  if (porcentaje < margenMinimo) {
    return { valido: false, razon: `Margen bajo: ${porcentaje}% (mínimo ${margenMinimo}%)` };
  }

  return { valido: true as const };
}
import Decimal from 'decimal.js';
import { catalogo } from './catalogo-cache';
import {
  dbLocal,
  siguienteNumero,
  codigoDispositivo,
  type ItemVentaLocal,
  type VentaLocal,
} from './db-local';
import { encolar } from './cola-sync';

export interface DesglosePago {
  metodo: 'efectivo' | 'posnet' | 'billetera' | 'cuenta_corriente';
  monto: number;
}

export interface ItemCarrito extends ItemVentaLocal {
  requiereCantidad: boolean;
  lineaId: string;
}

export interface EstadoCarrito {
  items: ItemCarrito[];
  cantidadItems: number;
  subtotal: number;
  total: number;
  hayPendientes: boolean;
}

export interface ClienteVenta {
  id: string;
  nombre: string;
}

type Escucha = (estado: EstadoCarrito) => void;

/**
 * Lo que se le recarga al costo en una venta libre.
 *
 * La fiambrería vende a granel y el precio se arma sumándole un 60%
 * a lo que se pagó por la mercadería, mirando el total de la factura
 * (el neto más el IVA). Como el costo exacto de cada pesada no se
 * puede saber, se lo estima al revés, a partir del precio de venta.
 *
 * El granel se compra con factura A, así que el IVA de la compra es
 * crédito fiscal y el costo que hay que guardar es el NETO, no el
 * total pagado. Por eso el divisor son dos pasos:
 *
 *   precio de venta (con IVA) / 1,21  -> lo que queda de la venta
 *   eso                       / 1,60  -> el costo neto estimado
 *
 * O sea precio / 1,936. Con ese número el margen real da justo el
 * 60%, porque el IVA de la compra y el de la venta se compensan.
 * Si se dividiera solo por 1,60 el margen real caería al 32% y el
 * reporte mostraría una ganancia que no existe.
 *
 * Antes la venta libre guardaba costo cero y los reportes contaban
 * todo como ganancia. Con $9,8 millones mensuales pasando por ahí,
 * eso inflaba la ganancia en unos $6,1 millones por mes.
 *
 * Es una estimación y se nota en los números, pero es mucho más
 * cercana que cero. El mismo porcentaje vale para las dos sucursales.
 */
const RECARGO_VENTA_LIBRE = 60;
const IVA_VENTA_LIBRE = 21;

/** precio con IVA -> costo neto estimado. Son 1,60 x 1,21 = 1,936. */
const DIVISOR_VENTA_LIBRE = new Decimal(RECARGO_VENTA_LIBRE)
  .div(100)
  .plus(1)
  .times(new Decimal(IVA_VENTA_LIBRE).div(100).plus(1));

export class VentaEngine {
  private items = new Map<string, ItemCarrito>();
  private escuchas = new Set<Escucha>();
  private avisoStock: string | null = null;

  /*
   * Mientras una venta se está registrando, esta bandera queda en true
   * y cualquier otra llamada a cobrar() se rechaza.
   *
   * Entre que se toca el botón y que la pantalla cambia hay un ida y
   * vuelta a IndexedDB: un segundo toque en ese hueco entraba como una
   * venta nueva. Así se registraron 26 ventas duplicadas en tres meses.
   * Dos clientes que compran lo mismo uno detrás del otro no se ven
   * afectados: la bandera dura lo que tarda la escritura, no segundos.
   */
  private cobrando = false;

  constructor(
    private sucursalId: string,
    private vendedorId: string,
    private codigoSucursal: string,
    private puntoVenta: number,
  ) {}

  escanear(codigo: string):
    | { ok: true; item: ItemCarrito; nuevo: boolean }
    | { ok: false; codigo: string } {

    const articulo = catalogo.porCodigo(codigo);
    if (!articulo) return { ok: false, codigo };

    return { ok: true, ...this.agregar(articulo.id) };
  }

  /**
   * Agrega un artículo del catálogo. Los genéricos (venta libre) y
   * los de servicio con comisión tiran error para que la pantalla
   * abra el cuadro correspondiente en su lugar — ninguno tiene un
   * precio fijo que este método pueda usar.
   */
  agregar(articuloId: string): { item: ItemCarrito; nuevo: boolean } {
    const articulo = catalogo.obtener(articuloId);
    if (!articulo) throw new Error('Artículo no encontrado en el catálogo');

    if (articulo.esGenerico) {
      throw new Error('Usá "Venta libre" para cargar este tipo de artículo');
    }

    if (articulo.esServicioComision) {
      throw new Error('SERVICIO_COMISION');
    }

    const existente = this.items.get(articuloId);
    const porPeso = articulo.unidad !== 'unidad';

    if (!porPeso) {
      const disponible = catalogo.stockDe(articuloId);
      const enCarrito = existente?.cantidad ?? 0;
      if (enCarrito + 1 > disponible) {
        this.avisoStock = `Stock insuficiente de ${articulo.nombre} (quedan ${disponible})`;
      }
    }

    if (existente) {
      if (!porPeso) {
        existente.cantidad += 1;
        existente.subtotal = this.subtotalDe(existente);
      }
      this.emitir();
      return { item: existente, nuevo: false };
    }

    const item: ItemCarrito = {
      lineaId: articulo.id,
      articuloId: articulo.id,
      nombre: articulo.nombre,
      unidad: articulo.unidad,
      cantidad: porPeso ? 0 : 1,
      precioUnitario: articulo.precioVentaFinal,
      descuentoPorcentaje: 0,
      subtotal: porPeso ? 0 : articulo.precioVentaFinal,
      costoUnitarioSnapshot: articulo.costoUnitario,
      requiereCantidad: porPeso,
    };

    this.items.set(item.lineaId, item);
    this.emitir();
    return { item, nuevo: true };
  }

  agregarLibre(
    descripcion: string,
    precioUnitario: number,
    cantidad = 1,
  ): ItemCarrito {
    const generico = catalogo.obtenerGenerico();
    if (!generico) {
      throw new Error('El artículo de venta libre no está configurado');
    }

    const texto = descripcion.trim() || 'Artículo varios';
    const monto = Math.max(0, precioUnitario);
    const cant = Math.max(0.001, cantidad);

    const item: ItemCarrito = {
      lineaId: `libre:${crypto.randomUUID()}`,
      articuloId: generico.id,
      nombre: texto,
      unidad: 'unidad',
      cantidad: cant,
      precioUnitario: monto,
      descuentoPorcentaje: 0,
      subtotal: new Decimal(monto).times(cant).toDecimalPlaces(2).toNumber(),
      costoUnitarioSnapshot: new Decimal(monto)
        .div(DIVISOR_VENTA_LIBRE)
        .toDecimalPlaces(4)
        .toNumber(),
      requiereCantidad: false,
      esGenerico: true,
    };

    this.items.set(item.lineaId, item);
    this.emitir();
    return item;
  }

 /**
   * Quiniela, recargas de celular, etc.
   *
   * Hay dos formas de calcular, según cómo cobra el rubro:
   *
   * - Comisión INCLUIDA (quiniela): el cliente paga los $500 que
   *   juega. De eso, un 8% queda para el comercio y el resto se
   *   rinde a la agencia. Se cobra 500, la ganancia es 40.
   *
   * - Comisión SUMADA (recargas): el cliente carga $1.000 y paga
   *   $1.100. Los $1.000 van a la distribuidora y los $100 quedan.
   *   Se cobra 1.100, la ganancia es 100.
   *
   * En los dos casos el costo de la línea es lo que hay que rendir,
   * así los reportes de margen muestran la ganancia real.
   *
   * No descuenta stock: no hay "stock" de un número de lotería.
   */
  agregarServicio(articuloId: string, monto: number): ItemCarrito {
    const articulo = catalogo.obtener(articuloId);
    if (!articulo) throw new Error('Artículo no encontrado en el catálogo');
    if (!articulo.esServicioComision) {
      throw new Error('Este artículo no está configurado como servicio con comisión');
    }

    const m = new Decimal(Math.max(0, monto));
    const comision = new Decimal(articulo.comisionPorcentaje ?? 0);

    // aRendir: lo que se le entrega a la agencia o distribuidora.
    // aCobrar: lo que paga el cliente.
    let aRendir: Decimal;
    let aCobrar: Decimal;

    if (articulo.comisionSobreMonto) {
      // El monto es lo que se rinde; la comisión se suma al cobro
      aRendir = m;
      aCobrar = m.plus(m.times(comision).div(100));
    } else {
      // El monto es lo que se cobra; la comisión sale de adentro
      aCobrar = m;
      aRendir = m.minus(m.times(comision).div(100));
    }

    const item: ItemCarrito = {
      lineaId: `servicio:${crypto.randomUUID()}`,
      articuloId: articulo.id,
      nombre: articulo.nombre,
      unidad: 'unidad',
      cantidad: 1,
      precioUnitario: aCobrar.toDecimalPlaces(2).toNumber(),
      descuentoPorcentaje: 0,
      subtotal: aCobrar.toDecimalPlaces(2).toNumber(),
      costoUnitarioSnapshot: aRendir.toDecimalPlaces(2).toNumber(),
      requiereCantidad: false,
      esServicio: true,
    };

    this.items.set(item.lineaId, item);
    this.emitir();
    return item;
  }

  setCantidad(lineaId: string, cantidad: number) {
    const item = this.items.get(lineaId);
    if (!item) return;

    if (!Number.isFinite(cantidad) || cantidad <= 0) {
      this.items.delete(lineaId);
    } else {
      item.cantidad = cantidad;
      item.requiereCantidad = false;
      item.subtotal = this.subtotalDe(item);
    }
    this.emitir();
  }

  setDescuento(lineaId: string, porcentaje: number) {
    const item = this.items.get(lineaId);
    if (!item) return;

    item.descuentoPorcentaje = Math.max(0, Math.min(100, porcentaje));
    item.subtotal = this.subtotalDe(item);
    this.emitir();
  }

  quitar(lineaId: string) {
    this.items.delete(lineaId);
    this.emitir();
  }

  quitarUltimo() {
    const ultimo = [...this.items.keys()].pop();
    if (ultimo) this.quitar(ultimo);
  }

  limpiar() {
    this.items.clear();
    this.avisoStock = null;
    this.emitir();
  }

  consumirAvisoStock(): string | null {
    const aviso = this.avisoStock;
    this.avisoStock = null;
    return aviso;
  }

  async cobrar(
    pagos: DesglosePago[],
    recibidoEfectivo?: number,
    cliente?: ClienteVenta,
  ): Promise<VentaLocal> {
    if (this.cobrando) {
      throw new Error('La venta se está registrando, esperá un momento');
    }

    const items = [...this.items.values()];
    if (items.length === 0) throw new Error('No hay artículos para cobrar');

    const pendiente = items.find((i) => i.requiereCantidad || i.cantidad <= 0);
    if (pendiente) throw new Error(`Falta la cantidad de ${pendiente.nombre}`);

    if (pagos.length === 0) throw new Error('Falta indicar cómo se cobra');

    const total = items.reduce((acc, i) => acc.plus(i.subtotal), new Decimal(0));
    const sumaPagos = pagos.reduce(
      (acc, p) => acc.plus(p.monto),
      new Decimal(0),
    );

    if (sumaPagos.minus(total).abs().greaterThan(0.01)) {
      throw new Error(
        `Los pagos suman ${sumaPagos.toFixed(2)} y el total es ${total.toFixed(2)}`,
      );
    }

    const usaCuentaCorriente = pagos.some((p) => p.metodo === 'cuenta_corriente');
    if (usaCuentaCorriente && !cliente) {
      throw new Error('Elegí un cliente para la parte a cuenta corriente');
    }

    const metodoPago = pagos.length === 1 ? pagos[0].metodo : 'mixto';
    const subtotal = items.reduce(
      (acc, i) => acc.plus(new Decimal(i.precioUnitario).times(i.cantidad)),
      new Decimal(0),
    );

    const parteEfectivo = pagos.find((p) => p.metodo === 'efectivo');

    this.cobrando = true;

    try {
      const venta: VentaLocal = {
        id: crypto.randomUUID(),
        numeroFactura: await this.numeroFactura(),
        fecha: new Date().toISOString(),
        sucursalId: this.sucursalId,
        vendedorId: this.vendedorId,
        clienteId: cliente?.id ?? null,
        clienteNombre: cliente?.nombre ?? null,
        items: items.map(({ requiereCantidad, lineaId, ...resto }) => resto),
        subtotal: subtotal.toDecimalPlaces(2).toNumber(),
        descuentoTotal: subtotal.minus(total).toDecimalPlaces(2).toNumber(),
        total: total.toDecimalPlaces(2).toNumber(),
        recibido: recibidoEfectivo ?? null,
        vuelto:
          recibidoEfectivo != null
            ? new Decimal(recibidoEfectivo)
                .minus(parteEfectivo?.monto ?? 0)
                .toDecimalPlaces(2)
                .toNumber()
            : null,
        metodoPago,
        pagos,
        remitoNumero: null,
        syncedAt: null,
      };

      await dbLocal.ventas.put(venta);

      for (const item of items) {
        if (item.esGenerico || item.esServicio) continue;

        catalogo.descontar(item.articuloId, item.cantidad);

        const actual = await dbLocal.stock.get(item.articuloId);
        if (actual) {
          await dbLocal.stock.put({
            articuloId: item.articuloId,
            cantidad: actual.cantidad - item.cantidad,
          });
        }
      }

      const parteCtaCte = pagos.find((p) => p.metodo === 'cuenta_corriente');
      if (parteCtaCte && cliente) {
        const local = await dbLocal.clientes.get(cliente.id);
        if (local) {
          await dbLocal.clientes.update(cliente.id, {
            saldo: new Decimal(local.saldo)
              .plus(parteCtaCte.monto)
              .toDecimalPlaces(2)
              .toNumber(),
          });
        }
      }

      await encolar('venta', venta);

      this.items.clear();
      this.avisoStock = null;
      this.emitir();

      return venta;
    } finally {
      this.cobrando = false;
    }
  }

  async emitirRemito(ventaId: string): Promise<string> {
    const venta = await dbLocal.ventas.get(ventaId);
    if (!venta) throw new Error('Venta no encontrada');
    if (venta.remitoNumero) return venta.remitoNumero;

    // El contador del remito también es local a cada dispositivo, así
    // que lleva el mismo código que la factura. El remito es interno,
    // no se declara ante ARCA, por eso no hace falta que sea
    // correlativo por punto de venta.
    const equipo = await codigoDispositivo();
    const n = await siguienteNumero(`remito:${this.puntoVenta}`);
    const numero =
      `${String(this.puntoVenta).padStart(4, '0')}-${equipo}-` +
      `${String(n).padStart(8, '0')}`;

    await dbLocal.ventas.update(ventaId, { remitoNumero: numero });
    await encolar('venta', { ...venta, remitoNumero: numero });

    return numero;
  }

  private async numeroFactura(): Promise<string> {
    /*
     * La fecha del comprobante es la del local, no la UTC.
     *
     * toISOString() devuelve UTC, y con las tres horas de diferencia
     * todo lo que se vendía después de las 21:00 quedaba numerado con
     * la fecha del día siguiente: una venta del 27/10 a las 20:59
     * salió como SUC01B-20261028-000001.
     *
     * El código del equipo evita que dos dispositivos de la misma
     * sucursal generen el mismo número: cada uno lleva su contador en
     * su propia base local y los dos empiezan en 1.
     */
    const d = new Date();
    const hoy =
      `${d.getFullYear()}` +
      `${String(d.getMonth() + 1).padStart(2, '0')}` +
      `${String(d.getDate()).padStart(2, '0')}`;

    const equipo = await codigoDispositivo();
    const n = await siguienteNumero(`factura:${this.codigoSucursal}:${hoy}`);

    return (
      `${this.codigoSucursal}-${hoy}-${equipo}-` +
      `${String(n).padStart(6, '0')}`
    );
  }

  private subtotalDe(item: ItemCarrito): number {
    const bruto = new Decimal(item.precioUnitario).times(item.cantidad);
    const descuento = bruto.times(item.descuentoPorcentaje).div(100);
    return bruto.minus(descuento).toDecimalPlaces(2).toNumber();
  }

  suscribir(fn: Escucha): () => void {
    this.escuchas.add(fn);
    fn(this.estado());
    return () => {
      this.escuchas.delete(fn);
    };
  }

  estado(): EstadoCarrito {
    const items = [...this.items.values()];

    const subtotal = items.reduce(
      (acc, i) => acc.plus(new Decimal(i.precioUnitario).times(i.cantidad)),
      new Decimal(0),
    );
    const total = items.reduce((acc, i) => acc.plus(i.subtotal), new Decimal(0));

    return {
      items,
      cantidadItems: items.length,
      subtotal: subtotal.toDecimalPlaces(2).toNumber(),
      total: total.toDecimalPlaces(2).toNumber(),
      hayPendientes: items.some((i) => i.requiereCantidad),
    };
  }

  private emitir() {
    const estado = this.estado();
    for (const fn of this.escuchas) fn(estado);
  }
}
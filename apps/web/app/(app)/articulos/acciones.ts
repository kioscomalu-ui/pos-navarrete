'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { createClient } from '@/lib/supabase-server';
import { getSesion, puedeEditarCatalogo } from '@/lib/sesion';
import { calcularPrecio, validarPrecio } from '@pos/shared/utils/calcular-precio';

const booleanoDeFormulario = z.preprocess(
  (v) => v === 'true' || v === 'on' || v === true,
  z.boolean(),
);

/**
 * Un campo numérico vacío llega como cadena vacía y z.coerce lo
 * convertiría en 0. Acá un campo vacío es "no lo sé", no cero.
 */
const numeroOpcional = z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? undefined : v),
  z.coerce.number().min(0).optional(),
);

const esquema = z.object({
  codigoBarras: z.string().trim().optional(),
  codigoInterno: z.string().trim().optional(),
  nombre: z.string().trim().min(2, 'El nombre es obligatorio'),
  descripcion: z.string().trim().optional(),
  categoriaId: z.string().uuid().optional().or(z.literal('')),
  unidad: z.enum(['unidad', 'kg', 'litro', 'metro']),

  costoUnitario: z.coerce.number().min(0, 'El costo no puede ser negativo'),
  margenTipo: z.enum(['porcentaje', 'importe']),
  margenValor: z.coerce.number(),
  reglaRedondeo: z.enum([
    'sin_redondeo',
    'al_peso',
    'al_cincuenta',
    'a_la_decena',
    'a_la_centena',
  ]),

  precioManual: booleanoDeFormulario.optional(),
  precioFijo: z.coerce.number().min(0).optional(),

  stockMinimo: z.coerce.number().min(0),
  stockMaximo: z.coerce.number().min(0).optional(),
  proveedorId: z.string().uuid().optional().or(z.literal('')),

  // Datos de la relación con el proveedor, solo al crear el artículo
  codigoProveedor: z.string().trim().optional(),
  unidadesPorBulto: numeroOpcional,

  esServicioComision: booleanoDeFormulario.optional(),
  comisionPorcentaje: z.coerce.number().min(0).max(100).optional(),
  comisionSobreMonto: booleanoDeFormulario.optional(),
  // Las cuatro alícuotas vigentes en Argentina. Se valida contra una
  // lista cerrada para que un valor inventado no llegue a la base y
  // después rompa el desglose del reporte fiscal.
  alicuotaIva: z.coerce
    .number()
    .refine((v) => [0, 10.5, 21, 27].includes(v), 'Alícuota de IVA no válida'),
});

export type EstadoForm = { error?: string; campo?: string };

/**
 * A dónde volver después de guardar.
 *
 * Viene en un campo oculto del formulario con la dirección del
 * listado tal como lo dejó la persona: búsqueda, orden, página y el
 * ancla de la fila. Se acepta solo si apunta al listado de
 * artículos; si no, cualquiera podría armar un formulario que al
 * guardar mande a otro sitio.
 */
function destinoAlGuardar(valor: FormDataEntryValue | null): string {
  const v = typeof valor === 'string' ? valor : '';
  return /^\/articulos(\?|#|$)/.test(v) ? v : '/articulos';
}

export async function guardarArticulo(
  _prev: EstadoForm,
  formData: FormData,
): Promise<EstadoForm> {
  const sesion = await getSesion();
  if (!puedeEditarCatalogo(sesion.rol)) {
    return { error: 'No tenés permisos para editar el catálogo' };
  }

  const volver = destinoAlGuardar(formData.get('volver'));

  const parsed = esquema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const primero = parsed.error.issues[0];
    return { error: primero.message, campo: String(primero.path[0]) };
  }

  const d = parsed.data;
  const esServicio = !!d.esServicioComision;
  const supabase = await createClient();
  const id = formData.get('id') as string | null;

  if (esServicio) {
    if (!d.comisionPorcentaje || d.comisionPorcentaje <= 0 || d.comisionPorcentaje > 100) {
      return {
        error: 'Ingresá una comisión entre 0 y 100',
        campo: 'comisionPorcentaje',
      };
    }

    const fila = {
      codigo_barras: null,
      codigo_interno: null,
      nombre: d.nombre,
      descripcion: d.descripcion || null,
      categoria_id: d.categoriaId || null,
      unidad: 'unidad' as const,
      costo_unitario: 0,
      proveedor_principal_id: null,
      margen_tipo: 'importe' as const,
      margen_valor: 0,
      precio_venta_base: 0,
      redondeo_aplicado: 0,
      precio_venta_final: 0,
      precio_manual: false,
      stock_minimo: 0,
      stock_maximo: null,
      es_servicio_comision: true,
      comision_porcentaje: d.comisionPorcentaje,
      comision_sobre_monto: !!d.comisionSobreMonto,
      alicuota_iva: d.alicuotaIva,
    };

    const { error } = id
      ? await supabase.from('articulos').update(fila).eq('id', id)
      : await supabase.from('articulos').insert({ ...fila, activo: true });

    if (error) return { error: error.message };

    revalidatePath('/articulos');
    if (id) revalidatePath(`/articulos/${id}`);
    redirect(volver);
  }

  const usarManual = !!d.precioManual && !!d.precioFijo && d.precioFijo > 0;

  if (d.precioManual && (!d.precioFijo || d.precioFijo <= 0)) {
    return {
      error: 'Ingresá el precio de venta o destildá la opción',
      campo: 'precioFijo',
    };
  }

  const precio = usarManual
    ? {
        precioBase: d.precioFijo!,
        redondeoAplicado: 0,
        precioFinal: d.precioFijo!,
      }
    : calcularPrecio({
        costoUnitario: d.costoUnitario,
        margenTipo: d.margenTipo,
        margenValor: d.margenValor,
        reglaRedondeo: d.reglaRedondeo,
      });

  const validacion = validarPrecio(d.costoUnitario, precio.precioFinal);
  if (!validacion.valido) {
    return {
      error: validacion.razon,
      campo: usarManual ? 'precioFijo' : 'margenValor',
    };
  }

  const fila = {
    codigo_barras: d.codigoBarras || null,
    codigo_interno: d.codigoInterno || null,
    nombre: d.nombre,
    descripcion: d.descripcion || null,
    categoria_id: d.categoriaId || null,
    unidad: d.unidad,
    costo_unitario: d.costoUnitario,
    proveedor_principal_id: d.proveedorId || null,
    margen_tipo: d.margenTipo,
    margen_valor: d.margenValor,
    precio_venta_base: precio.precioBase,
    redondeo_aplicado: precio.redondeoAplicado,
    precio_venta_final: precio.precioFinal,
    precio_manual: usarManual,
    stock_minimo: d.stockMinimo,
    stock_maximo: d.stockMaximo || null,
    es_servicio_comision: false,
    comision_porcentaje: null,
    comision_sobre_monto: false,
    alicuota_iva: d.alicuotaIva,
  };

  let articuloId = id;

  if (id) {
    const { error } = await supabase.from('articulos').update(fila).eq('id', id);
    if (error) return errorDeArticulo(error);
  } else {
    // Hace falta el id del artículo recién creado para poder dejarlo
    // relacionado con su proveedor en el mismo paso.
    const { data, error } = await supabase
      .from('articulos')
      .insert({ ...fila, activo: true })
      .select('id')
      .single();

    if (error) return errorDeArticulo(error);
    articuloId = data?.id;
  }

  /*
   * Al crear, si se eligió proveedor, queda cargada la relación con
   * su código y su divisor. Antes el alta guardaba solo el id del
   * proveedor principal y había que volver a entrar al artículo para
   * cargar el resto.
   *
   * Al editar no se toca: de eso se encarga el panel de proveedores,
   * que maneja varios a la vez.
   */
  if (!id && articuloId && d.proveedorId) {
    const { error: errorRelacion } = await supabase
      .from('articulos_proveedores')
      .upsert(
        {
          articulo_id: articuloId,
          proveedor_id: d.proveedorId,
          codigo_proveedor: d.codigoProveedor || null,
          costo_proveedor: d.costoUnitario,
          unidades_por_bulto: d.unidadesPorBulto ?? null,
          activo: true,
        },
        { onConflict: 'articulo_id,proveedor_id' },
      );

    // El artículo ya quedó creado: si falla solo la relación, se avisa
    // en vez de dejar creer que se guardó todo.
    if (errorRelacion) {
      return {
        error:
          'El artículo se creó, pero no se pudo relacionar con el proveedor: ' +
          errorRelacion.message,
      };
    }
  }

  revalidatePath('/articulos');
  if (id) revalidatePath(`/articulos/${id}`);
  redirect(volver);
}

function errorDeArticulo(error: { code?: string; message: string }): EstadoForm {
  if (error.code === '23505') {
    return {
      error: 'Ya existe un artículo con ese código de barras',
      campo: 'codigoBarras',
    };
  }
  return { error: error.message };
}

/**
 * Da de baja un artículo o lo reactiva. Nunca borra: el artículo
 * conserva su historial de ventas, costos y proveedores, y solo deja
 * de ofrecerse en la caja y en el catálogo.
 */
export async function alternarActivoArticulo(id: string, activo: boolean) {
  const sesion = await getSesion();
  if (!puedeEditarCatalogo(sesion.rol)) {
    throw new Error('Tu rol no puede dar de baja artículos');
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from('articulos')
    .update({ activo })
    .eq('id', id);

  // Antes el error se descartaba: el botón no hacía nada y nadie
  // sabía por qué.
  if (error) throw new Error(error.message);

  revalidatePath('/articulos');
  revalidatePath(`/articulos/${id}`);
}

export async function ajustarStock(
  articuloId: string,
  cantidadNueva: number,
  razon: string,
): Promise<EstadoForm> {
  const sesion = await getSesion();
  if (!puedeEditarCatalogo(sesion.rol)) {
    return { error: 'No tenés permisos para ajustar stock' };
  }

  if (!Number.isFinite(cantidadNueva) || cantidadNueva < 0) {
    return { error: 'La cantidad tiene que ser un número positivo' };
  }

  if (razon.trim().length < 3) {
    return { error: 'Indicá el motivo del ajuste' };
  }

  const supabase = await createClient();

  const { data: actual } = await supabase
    .from('stock_sucursal')
    .select('cantidad_actual')
    .eq('articulo_id', articuloId)
    .eq('sucursal_id', sesion.sucursalId)
    .maybeSingle();

  const anterior = Number(actual?.cantidad_actual ?? 0);

  const { error } = await supabase.from('stock_sucursal').upsert(
    {
      articulo_id: articuloId,
      sucursal_id: sesion.sucursalId,
      cantidad_actual: cantidadNueva,
      ultimo_conteo: new Date().toISOString(),
    },
    { onConflict: 'articulo_id,sucursal_id' },
  );

  if (error) return { error: error.message };

  await supabase.from('historial_stock').insert({
    articulo_id: articuloId,
    sucursal_id: sesion.sucursalId,
    cantidad_anterior: anterior,
    cantidad_nueva: cantidadNueva,
    tipo_movimiento: 'ajuste',
    usuario_id: sesion.usuarioId,
    razon: razon.trim(),
  });

  revalidatePath('/articulos');
  revalidatePath(`/articulos/${articuloId}`);
  revalidatePath('/reportes/faltantes');
  return {};
}

export async function crearCategoria(nombre: string): Promise<EstadoForm> {
  const sesion = await getSesion();
  if (!puedeEditarCatalogo(sesion.rol)) {
    return { error: 'No tenés permisos' };
  }

  const limpio = nombre.trim();
  if (limpio.length < 2) return { error: 'El nombre es muy corto' };

  const supabase = await createClient();
  const { error } = await supabase
    .from('categorias_articulos')
    .insert({ nombre: limpio });

  if (error) {
    return error.code === '23505'
      ? { error: 'Ya existe una categoría con ese nombre' }
      : { error: error.message };
  }

  revalidatePath('/articulos');
  return {};
}

export async function liberarPrecioManual(
  articuloId: string,
): Promise<EstadoForm> {
  const sesion = await getSesion();
  if (!puedeEditarCatalogo(sesion.rol)) {
    return { error: 'No tenés permisos' };
  }

  const supabase = await createClient();

  const { data: articulo } = await supabase
    .from('articulos')
    .select('costo_unitario, margen_tipo, margen_valor')
    .eq('id', articuloId)
    .maybeSingle();

  if (!articulo) return { error: 'Artículo no encontrado' };

  const { data: sucursal } = await supabase
    .from('sucursales')
    .select('regla_redondeo')
    .eq('id', sesion.sucursalId)
    .maybeSingle();

  const precio = calcularPrecio({
    costoUnitario: Number(articulo.costo_unitario),
    margenTipo: articulo.margen_tipo,
    margenValor: Number(articulo.margen_valor),
    reglaRedondeo: sucursal?.regla_redondeo ?? 'al_peso',
  });

  const { error } = await supabase
    .from('articulos')
    .update({
      precio_manual: false,
      precio_venta_base: precio.precioBase,
      redondeo_aplicado: precio.redondeoAplicado,
      precio_venta_final: precio.precioFinal,
    })
    .eq('id', articuloId);

  if (error) return { error: error.message };

  revalidatePath('/articulos');
  revalidatePath(`/articulos/${articuloId}`);
  revalidatePath('/reportes/precios-fijos');
  return {};
}
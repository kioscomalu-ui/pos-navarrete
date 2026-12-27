import Link from 'next/link';
import { createClient } from '@/lib/supabase-server';
import { getSesion, puedeEditarCatalogo } from '@/lib/sesion';
import { formatearPrecio } from '@pos/shared/constants/empresa';
import { calcularMargen } from '@pos/shared/utils/calcular-precio';
import { BotonPedirStock } from '@/components/chat/BotonPedirStock';
import { BotonActivoArticulo } from '@/components/articulos/BotonActivoArticulo';

const SELECT_ARTICULO = `
  id, codigo_barras, codigo_interno, nombre, unidad, activo,
  costo_unitario, precio_venta_final, stock_minimo, alicuota_iva,
  categorias_articulos(nombre),
  stock_sucursal(cantidad_disponible, sucursal_id)
`;

const POR_PAGINA = 50;
/** Cuántas coincidencias por código de proveedor se muestran como máximo */
const MAX_POR_PROVEEDOR = 8;

/**
 * Columnas por las que se puede ordenar.
 *
 * `columna` es el nombre en la base, que no siempre coincide con el
 * del encabezado. `asc` es hacia dónde ordena el primer clic: los
 * textos arrancan de la A a la Z y los números de mayor a menor,
 * que es lo que uno busca cuando hace clic en Costo o en Margen.
 *
 * margen_pct no es una columna de la tabla sino una función que
 * recibe la fila; PostgREST la trata como si fuera una columna más.
 * Así el orden sale de la base, sobre todos los artículos, y no de
 * reordenar las cincuenta filas que ya salieron.
 *
 * Stock queda afuera a propósito: vive en stock_sucursal, una tabla
 * aparte, y PostgREST no ordena la tabla principal por una columna
 * de otra. Eso necesita una función propia.
 */
const ORDENABLES = {
  nombre: { columna: 'nombre', asc: true },
  codigo: { columna: 'codigo_barras', asc: true },
  costo: { columna: 'costo_unitario', asc: false },
  precio: { columna: 'precio_venta_final', asc: false },
  margen: { columna: 'margen_pct', asc: false },
} as const;

type CampoOrden = keyof typeof ORDENABLES;

interface StockFila {
  cantidad_disponible: number;
  sucursal_id: string;
}

/**
 * Escapa los caracteres que rompen el filtro .or() de PostgREST.
 * Sin esto, un término con coma o paréntesis genera una consulta inválida.
 */
function limpiarTermino(q: string): string {
  return q.trim().replace(/[,()\\]/g, ' ');
}

export default async function ArticulosPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    inactivos?: string;
    pagina?: string;
    orden?: string;
    dir?: string;
  }>;
}) {
  const {
    q,
    inactivos,
    pagina: paginaParam,
    orden: ordenParam,
    dir: dirParam,
  } = await searchParams;

  const verInactivos = inactivos === '1';
  const termino = q ? limpiarTermino(q) : '';

  const pagina = Math.max(1, Number(paginaParam) || 1);
  const desde = (pagina - 1) * POR_PAGINA;
  const hasta = desde + POR_PAGINA - 1;

  const orden: CampoOrden =
    ordenParam && ordenParam in ORDENABLES
      ? (ordenParam as CampoOrden)
      : 'nombre';

  const ascendente =
    dirParam === 'asc' ? true
    : dirParam === 'desc' ? false
    : ORDENABLES[orden].asc;

  const sesion = await getSesion();
  const supabase = await createClient();

  // --- Búsqueda principal: nombre, código de barras o código interno ---
  function armarQuery(campo: string, asc: boolean) {
    let qy = supabase
      .from('articulos')
      .select(SELECT_ARTICULO, { count: 'exact' })
      // Sin nullsFirst los nulos encabezan la lista al ordenar
      // descendente, y la primera página queda llena de artículos
      // sin costo o sin código cargado.
      .order(campo, { ascending: asc, nullsFirst: false })
      // Desempate estable: sin esto, dos artículos con el mismo
      // costo pueden cambiar de orden entre páginas y uno aparece
      // dos veces mientras otro no sale nunca.
      .order('nombre', { ascending: true })
      .range(desde, hasta);

    if (!verInactivos) qy = qy.eq('activo', true);

    if (termino) {
      qy = qy.or(
        [
          `nombre.ilike.%${termino}%`,
          `codigo_barras.ilike.%${termino}%`,
          `codigo_interno.ilike.%${termino}%`,
        ].join(','),
      );
    }

    return qy;
  }

  const query = armarQuery(ORDENABLES[orden].columna, ascendente);

  // --- Búsqueda por código de proveedor: corre en paralelo, siempre que
  //     haya término — no solo cuando la de arriba no encuentra nada.
  //     Así un artículo con coincidencia parcial de nombre no tapa a
  //     otro que coincide exacto por el código que usa su proveedor. ---
  const busquedaProveedor = termino
    ? supabase.rpc('buscar_por_codigo_proveedor', { p_texto: termino })
    : Promise.resolve({ data: null as any, error: null });

  let [{ data, error, count }, { data: coincidenciasProveedor }] =
    await Promise.all([query, busquedaProveedor]);

  /*
   * Si el orden pedido falla, se reintenta por nombre. El caso real
   * es margen_pct: si todavía no se creó en la base, la consulta
   * vuelve con error y el catálogo entero quedaría en blanco. Un
   * orden equivocado molesta; una página de artículos vacía frena
   * el mostrador.
   */
  if (error && orden !== 'nombre') {
    const reintento = await armarQuery('nombre', true);
    data = reintento.data;
    count = reintento.count;
    error = reintento.error;
  }

  const articulos = data ?? [];
  const total = count ?? 0;
  const totalPaginas = Math.max(1, Math.ceil(total / POR_PAGINA));

  // --- Combinar: traer los artículos completos de las coincidencias
  //     por proveedor que todavía no están en la página actual ---
  const idsYaListados = new Set(articulos.map((a) => a.id));
  const mapaCodigoProveedor = new Map<string, string>();

  for (const c of coincidenciasProveedor ?? []) {
    if (!idsYaListados.has(c.articulo_id)) {
      mapaCodigoProveedor.set(c.articulo_id, c.codigo_proveedor ?? '');
    }
  }

  const idsProveedor = [...mapaCodigoProveedor.keys()].slice(0, MAX_POR_PROVEEDOR);

  let articulosProveedor: typeof articulos = [];
  if (idsProveedor.length > 0) {
    const { data: encontrados } = await supabase
      .from('articulos')
      .select(SELECT_ARTICULO)
      .in('id', idsProveedor);

    articulosProveedor = (encontrados ?? []).filter(
      (a) => verInactivos || a.activo,
    );
  }

  const ctxChat = {
    usuarioId: sesion.usuarioId,
    nombreUsuario: sesion.nombre,
    sucursalId: sesion.sucursalId,
  };
  const puedeEditar = puedeEditarCatalogo(sesion.rol);

  /** Los parámetros que sobreviven a cualquier navegación */
  function base(): URLSearchParams {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (verInactivos) params.set('inactivos', '1');
    return params;
  }

  function urlPagina(p: number): string {
    const params = base();
    if (ordenParam) params.set('orden', ordenParam);
    if (dirParam) params.set('dir', dirParam);
    if (p > 1) params.set('pagina', String(p));
    const qs = params.toString();
    return qs ? `/articulos?${qs}` : '/articulos';
  }

  /**
   * La dirección exacta de esta vista del listado: búsqueda, orden
   * y página. Se le pasa a la ficha del artículo para que al
   * guardar vuelva acá y no al principio de todo.
   */
  const urlDeEstaVista = urlPagina(pagina);

  /**
   * Clic en un encabezado. Si ya se está ordenando por esa columna
   * se da vuelta; si no, arranca por donde conviene según el tipo de
   * dato. Vuelve a la página 1: seguir en la 7 con otro orden
   * muestra artículos que no tienen nada que ver.
   */
  function urlOrden(campo: CampoOrden): string {
    const params = base();
    const invertir = orden === campo;
    const asc = invertir ? !ascendente : ORDENABLES[campo].asc;

    params.set('orden', campo);
    params.set('dir', asc ? 'asc' : 'desc');
    return `/articulos?${params.toString()}`;
  }

  return (
    <div className="space-y-5">
      {/* --- Encabezado --- */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Artículos</h1>
          <p className="text-sm text-verde-claro mt-0.5">
            <span className="num">{total}</span> artículos
            {verInactivos && ' · incluyendo dados de baja'}
            {totalPaginas > 1 && (
              <>
                {' · página '}
                <span className="num">{pagina}</span> de{' '}
                <span className="num">{totalPaginas}</span>
              </>
            )}
          </p>
        </div>

        {puedeEditar && (
          <div className="flex gap-2 shrink-0">
            <Link
              href="/articulos/ajustar"
              className="px-3 py-2 text-sm rounded-lg ring-1 ring-tiza/60 bg-mostrador
                         hover:ring-verde-claro"
            >
              Ajustar precios
            </Link>
            <Link
              href="/articulos/importar"
              className="px-3 py-2 text-sm rounded-lg ring-1 ring-tiza/60 bg-mostrador
                         hover:ring-verde-claro"
            >
              Importar CSV
            </Link>
            <Link
              href="/articulos/nuevo"
              className="px-3 py-2 text-sm rounded-lg bg-verde-esmalte text-white
                         hover:bg-verde-hondo"
            >
              Nuevo artículo
            </Link>
          </div>
        )}
      </div>

      {/* --- Búsqueda --- */}
      <form className="flex gap-2">
        {verInactivos && <input type="hidden" name="inactivos" value="1" />}
        <input
          name="q"
          defaultValue={q}
          placeholder="Buscar por nombre, código propio o de proveedor…"
          className="input flex-1"
        />
        <button className="px-4 py-2 text-sm rounded-lg ring-1 ring-tiza/60 bg-mostrador hover:ring-verde-claro">
          Buscar
        </button>
        {q && (
          <Link
            href={verInactivos ? '/articulos?inactivos=1' : '/articulos'}
            className="px-4 py-2 text-sm text-verde-claro hover:text-verde-esmalte"
          >
            Limpiar
          </Link>
        )}
      </form>

      {error && (
        <p className="text-sm text-rojo-plomo font-mono">{error.message}</p>
      )}

      {/* --- Tabla --- */}
      <div className="bg-mostrador rounded-lg ring-1 ring-tiza/60 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[44rem]">
            <thead className="bg-papel text-verde-claro text-xs uppercase tracking-wide">
              <tr>
                <ThOrden campo="nombre" label="Artículo" izquierda
                         orden={orden} ascendente={ascendente} urlOrden={urlOrden} />
                <ThOrden campo="codigo" label="Código" izquierda
                         orden={orden} ascendente={ascendente} urlOrden={urlOrden} />
                <ThOrden campo="costo" label="Costo"
                         orden={orden} ascendente={ascendente} urlOrden={urlOrden} />
                <ThOrden campo="precio" label="Precio"
                         orden={orden} ascendente={ascendente} urlOrden={urlOrden} />
                <ThOrden campo="margen" label="Margen"
                         orden={orden} ascendente={ascendente} urlOrden={urlOrden} />
                {/* Stock no se puede ordenar: está en otra tabla */}
                <th className="text-right font-medium px-4 py-2.5">Stock</th>
                <th className="w-16 px-4 py-2.5"></th>
                <th className="w-24 px-4 py-2.5"></th>
              </tr>
            </thead>

            <tbody>
              {/* Coincidencias por código de proveedor: siempre arriba,
                  marcadas, para que salten a la vista sin mezclarse
                  en silencio con los resultados por nombre. */}
              {articulosProveedor.map((a, i) => (
                <FilaArticulo
                  key={`prov-${a.id}`}
                  articulo={a}
                  index={i}
                  sucursalId={sesion.sucursalId}
                  ctxChat={ctxChat}
                  puedeEditar={puedeEditar}
                  codigoProveedor={mapaCodigoProveedor.get(a.id)}
                  volver={urlDeEstaVista}
                />
              ))}

              {articulos.map((a, i) => (
                <FilaArticulo
                  key={a.id}
                  articulo={a}
                  index={articulosProveedor.length + i}
                  sucursalId={sesion.sucursalId}
                  ctxChat={ctxChat}
                  puedeEditar={puedeEditar}
                  volver={urlDeEstaVista}
                />
              ))}
            </tbody>
          </table>
        </div>

        {articulos.length === 0 && articulosProveedor.length === 0 && (
          <p className="px-4 py-12 text-center text-sm text-verde-claro/70">
            {q
              ? `No se encontró nada con "${q}", ni por nombre ni por código`
              : 'Todavía no hay artículos cargados'}
          </p>
        )}
      </div>

      {/* --- Paginación --- */}
      {totalPaginas > 1 && (
        <div className="flex items-center justify-center gap-2">
          <Link
            href={urlPagina(pagina - 1)}
            aria-disabled={pagina <= 1}
            className={`px-3 py-2 text-sm rounded-lg ring-1 ring-tiza/60 bg-mostrador ${
              pagina <= 1
                ? 'pointer-events-none opacity-30'
                : 'hover:ring-verde-claro'
            }`}
          >
            ← Anterior
          </Link>

          <span className="num text-sm text-verde-claro px-2">
            {pagina} / {totalPaginas}
          </span>

          <Link
            href={urlPagina(pagina + 1)}
            aria-disabled={pagina >= totalPaginas}
            className={`px-3 py-2 text-sm rounded-lg ring-1 ring-tiza/60 bg-mostrador ${
              pagina >= totalPaginas
                ? 'pointer-events-none opacity-30'
                : 'hover:ring-verde-claro'
            }`}
          >
            Siguiente →
          </Link>
        </div>
      )}

      {/* --- Ver dados de baja --- */}
      {puedeEditar && (
        <div className="text-center">
          <Link
            href={
              verInactivos
                ? `/articulos${q ? `?q=${encodeURIComponent(q)}` : ''}`
                : `/articulos?inactivos=1${q ? `&q=${encodeURIComponent(q)}` : ''}`
            }
            className="text-xs text-verde-claro hover:text-verde-esmalte"
          >
            {verInactivos
              ? 'Ocultar artículos dados de baja'
              : 'Ver también los dados de baja'}
          </Link>
        </div>
      )}
    </div>
  );
}

// ====================================================================
// Encabezado ordenable
// ====================================================================

function ThOrden({
  campo,
  label,
  orden,
  ascendente,
  urlOrden,
  izquierda,
}: {
  campo: CampoOrden;
  label: string;
  orden: CampoOrden;
  ascendente: boolean;
  urlOrden: (campo: CampoOrden) => string;
  izquierda?: boolean;
}) {
  const activo = orden === campo;

  return (
    <th
      className={`font-medium px-4 py-2.5 ${
        izquierda ? 'text-left' : 'text-right'
      }`}
    >
      <Link
        href={urlOrden(campo)}
        className={`inline-flex items-center gap-1 hover:text-verde-esmalte ${
          activo ? 'text-verde-esmalte' : ''
        }`}
      >
        {label}
        {/*
          La flecha también va en las columnas inactivas, apenas
          visible. Sin eso un encabezado ordenable se ve igual que
          uno común y nadie se entera de que se puede clickear.
        */}
        <span className={`text-[0.6rem] ${activo ? '' : 'opacity-25'}`}>
          {activo ? (ascendente ? '▲' : '▼') : '▼'}
        </span>
      </Link>
    </th>
  );
}

// ====================================================================
// Fila de la tabla
// ====================================================================

function FilaArticulo({
  articulo: a,
  index,
  sucursalId,
  ctxChat,
  puedeEditar,
  codigoProveedor,
  volver,
}: {
  articulo: any;
  index: number;
  sucursalId: string;
  ctxChat: { usuarioId: string; nombreUsuario: string; sucursalId: string };
  puedeEditar: boolean;
  codigoProveedor?: string;
  /** Dirección del listado tal como está ahora, para volver al guardar */
  volver: string;
}) {
  const costo = Number(a.costo_unitario);
  const precio = Number(a.precio_venta_final ?? 0);
  // El costo es neto y el precio lleva IVA: sin descontarlo, el
  // margen de la columna sale muy por encima del real.
  const margen = calcularMargen(costo, precio, Number(a.alicuota_iva ?? 0));

  const stock = (a.stock_sucursal as StockFila[])?.find(
    (s) => s.sucursal_id === sucursalId,
  );
  const disponible = Number(stock?.cantidad_disponible ?? 0);
  const bajoMinimo = disponible < Number(a.stock_minimo);

  /*
   * El ancla y el scroll-mt son lo que hace que al volver de editar
   * la pantalla quede parada en este renglón, debajo de la barra de
   * navegación, en vez de arriba de todo.
   */
  const volverAca = `${volver}${volver.includes('#') ? '' : `#art-${a.id}`}`;

  return (
    <tr
      id={`art-${a.id}`}
      className={`scroll-mt-24 ${index % 2 === 0 ? 'renglon-impar' : 'renglon-par'} ${
        !a.activo ? 'opacity-50' : ''
      } ${codigoProveedor !== undefined ? 'bg-ambar-suave' : ''}`}
    >
      <td className="px-4 py-2.5">
        <Link
          href={`/articulos/${a.id}?volver=${encodeURIComponent(volverAca)}`}
          className="hover:underline"
        >
          {a.nombre}
        </Link>
        {a.unidad !== 'unidad' && (
          <span className="ml-2 text-xs text-verde-claro">por {a.unidad}</span>
        )}
        {!a.activo && (
          <span className="ml-2 text-xs text-verde-claro">dado de baja</span>
        )}
        {codigoProveedor !== undefined && (
          <span
            className="ml-2 text-xs text-ambar-dial"
            title="Coincide por el código que usa el proveedor"
          >
            prov. {codigoProveedor || '—'}
          </span>
        )}
      </td>

      <td className="num px-4 py-2.5 text-xs text-verde-claro">
        {a.codigo_barras ?? a.codigo_interno ?? '—'}
      </td>

      <td className="num px-4 py-2.5 text-right text-verde-claro">
        {formatearPrecio(costo)}
      </td>

      <td className="num px-4 py-2.5 text-right font-medium">
        {formatearPrecio(precio)}
      </td>

      <td
        className={`num px-4 py-2.5 text-right ${
          margen.porcentaje < 10 ? 'text-rojo-plomo' : 'text-verde-claro'
        }`}
      >
        {margen.porcentaje}%
      </td>

      <td
        className={`num px-4 py-2.5 text-right ${
          bajoMinimo ? 'text-ambar-dial font-medium' : ''
        }`}
      >
        {a.unidad === 'unidad' ? disponible : disponible.toFixed(2)}
        <span className="text-verde-claro/60 ml-1 text-xs">
          {a.unidad === 'unidad' ? 'un' : a.unidad}
        </span>
      </td>

      <td className="px-4 py-2.5 text-right">
        <BotonPedirStock
          articulo={{ id: a.id, nombre: a.nombre }}
          ctx={ctxChat}
        />
      </td>

      <td className="px-4 py-2.5 text-right">
        {puedeEditar && (
          <BotonActivoArticulo
            id={a.id}
            activo={a.activo}
            nombre={a.nombre}
          />
        )}
      </td>
    </tr>
  );
}
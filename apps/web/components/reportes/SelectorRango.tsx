'use client';

import { useState } from 'react';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import {
  ETIQUETAS_RANGO,
  fechaHoyArgentina,
  type NombreRango,
} from '@/lib/rangos-fecha';

/** 2026-12-26 -> 26/12 */
function corta(iso: string): string {
  const [, mes, dia] = iso.split('-');
  return dia && mes ? `${dia}/${mes}` : iso;
}

export function SelectorRango() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const desdeUrl = params.get('desde') ?? '';
  const hastaUrl = params.get('hasta') ?? '';
  const aMedida = Boolean(desdeUrl && hastaUrl);

  /*
   * Con desde y hasta en la URL manda el rango a medida, aunque haya
   * quedado un rango= viejo dando vueltas. Si no, se marcarían dos
   * botones a la vez.
   */
  const actual = aMedida ? '' : (params.get('rango') ?? 'mes');

  const hoy = fechaHoyArgentina();

  const [abierto, setAbierto] = useState(aMedida);
  const [desde, setDesde] = useState(desdeUrl || hoy);
  const [hasta, setHasta] = useState(hastaUrl || hoy);

  function elegir(rango: string) {
    const nuevos = new URLSearchParams(params);
    nuevos.set('rango', rango);
    nuevos.delete('desde');
    nuevos.delete('hasta');
    setAbierto(false);
    router.push(`${pathname}?${nuevos}`);
  }

  function aplicar() {
    if (!desde || !hasta) return;

    // Puestos al revés se ordenan solos. Con desde mayor que hasta
    // el reporte saldría vacío y parecería que no hubo ventas.
    const [d, h] = desde <= hasta ? [desde, hasta] : [hasta, desde];

    const nuevos = new URLSearchParams(params);
    nuevos.delete('rango');
    nuevos.set('desde', d);
    nuevos.set('hasta', h);
    router.push(`${pathname}?${nuevos}`);
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-1 flex-wrap">
        {(Object.keys(ETIQUETAS_RANGO) as NombreRango[]).map((r) => (
          <button
            key={r}
            onClick={() => elegir(r)}
            className={`px-3 py-1.5 text-sm rounded transition ${
              actual === r
                ? 'bg-neutral-900 text-white'
                : 'text-neutral-600 hover:bg-neutral-100'
            }`}
          >
            {ETIQUETAS_RANGO[r]}
          </button>
        ))}

        <button
          onClick={() => setAbierto((v) => !v)}
          aria-expanded={abierto}
          className={`px-3 py-1.5 text-sm rounded transition ${
            aMedida
              ? 'bg-neutral-900 text-white'
              : 'text-neutral-600 hover:bg-neutral-100'
          }`}
        >
          {aMedida ? `${corta(desdeUrl)} al ${corta(hastaUrl)}` : 'Otro período'}
        </button>
      </div>

      {abierto && (
        <div className="flex gap-2 items-end flex-wrap bg-white border
                        border-neutral-200 rounded p-3">
          <label className="text-xs text-neutral-500">
            Desde
            <input
              type="date"
              value={desde}
              max={hoy}
              onChange={(e) => setDesde(e.target.value)}
              className="block mt-1 px-2 py-1.5 text-sm border border-neutral-300
                         rounded focus:outline-none focus:border-neutral-900"
            />
          </label>

          <label className="text-xs text-neutral-500">
            Hasta
            <input
              type="date"
              value={hasta}
              max={hoy}
              onChange={(e) => setHasta(e.target.value)}
              className="block mt-1 px-2 py-1.5 text-sm border border-neutral-300
                         rounded focus:outline-none focus:border-neutral-900"
            />
          </label>

          <button
            onClick={aplicar}
            className="px-4 py-1.5 text-sm bg-neutral-900 text-white rounded"
          >
            Ver
          </button>

          {aMedida && (
            <button
              onClick={() => elegir('mes')}
              className="px-3 py-1.5 text-sm text-neutral-500 hover:text-neutral-900"
            >
              Quitar
            </button>
          )}
        </div>
      )}
    </div>
  );
}

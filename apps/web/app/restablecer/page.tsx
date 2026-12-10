'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';

type Estado = 'verificando' | 'listo' | 'invalido';

export default function RestablecerPassword() {
  const router = useRouter();
  const [estado, setEstado] = useState<Estado>('verificando');
  const [nueva, setNueva] = useState('');
  const [confirmar, setConfirmar] = useState('');
  const [ver, setVer] = useState(false);
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);

  // Al abrir el enlace del correo, el cliente de Supabase canjea solo el
  // código de la URL por una sesión de recuperación. getSession() espera a
  // que ese canje termine; si no hay sesión, el enlace venció o ya se usó.
  useEffect(() => {
    let activo = true;

    const { data: sub } = supabase.auth.onAuthStateChange((evento) => {
      if (evento === 'PASSWORD_RECOVERY' && activo) setEstado('listo');
    });

    supabase.auth.getSession().then(({ data }) => {
      if (!activo) return;
      setEstado((actual) =>
        actual === 'listo' ? 'listo' : data.session ? 'listo' : 'invalido',
      );
    });

    return () => {
      activo = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  const coinciden = nueva.length > 0 && nueva === confirmar;

  async function guardar() {
    setError('');

    if (nueva.length < 6) {
      setError('La contraseña necesita al menos 6 caracteres');
      return;
    }
    if (!coinciden) {
      setError('Las dos contraseñas no coinciden');
      return;
    }

    setGuardando(true);
    const { error } = await supabase.auth.updateUser({ password: nueva });
    setGuardando(false);

    if (error) {
      setError(
        error.message.toLowerCase().includes('different')
          ? 'La contraseña nueva tiene que ser distinta de la anterior'
          : error.message,
      );
      return;
    }

    router.push('/caja');
    router.refresh();
  }

  return (
    <main className="min-h-screen flex items-center justify-center bg-neutral-100">
      <div className="w-full max-w-sm bg-white p-8 rounded-lg shadow-sm">
        <h1 className="text-xl font-semibold tracking-tight mb-1">
          Contraseña nueva
        </h1>

        {estado === 'verificando' && (
          <p className="text-sm text-neutral-500 mt-4">Verificando enlace…</p>
        )}

        {estado === 'invalido' && (
          <div className="space-y-4 mt-4">
            <p className="text-sm text-neutral-700">
              El enlace venció o ya fue usado. Pedí uno nuevo y abrilo desde el
              mismo dispositivo y navegador donde lo solicitaste.
            </p>
            <Link
              href="/recuperar"
              className="block w-full py-2 text-center bg-neutral-900 text-white rounded font-medium"
            >
              Pedir otro enlace
            </Link>
          </div>
        )}

        {estado === 'listo' && (
          <>
            <p className="text-sm text-neutral-500 mb-6">
              Elegí la contraseña con la que vas a ingresar de ahora en adelante.
            </p>

            <div className="space-y-3">
              <div className="relative">
                <input
                  type={ver ? 'text' : 'password'}
                  placeholder="Contraseña nueva"
                  value={nueva}
                  onChange={(e) => setNueva(e.target.value)}
                  autoComplete="new-password"
                  className="w-full px-3 py-2 pr-20 border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
                />
                <button
                  type="button"
                  onClick={() => setVer((v) => !v)}
                  aria-label={ver ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 px-2 py-1
                             text-xs text-neutral-500 hover:text-neutral-900"
                >
                  {ver ? 'Ocultar' : 'Ver'}
                </button>
              </div>

              <input
                type={ver ? 'text' : 'password'}
                placeholder="Repetir contraseña nueva"
                value={confirmar}
                onChange={(e) => setConfirmar(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && guardar()}
                autoComplete="new-password"
                className="w-full px-3 py-2 border border-neutral-300 rounded focus:outline-none focus:border-neutral-900"
              />

              <p className="text-xs text-neutral-500">Al menos 6 caracteres</p>

              {error && <p className="text-sm text-red-600">{error}</p>}

              <button
                onClick={guardar}
                disabled={guardando || !nueva || !confirmar}
                className="w-full py-2 bg-neutral-900 text-white rounded font-medium disabled:opacity-40"
              >
                {guardando ? 'Guardando…' : 'Guardar contraseña'}
              </button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}

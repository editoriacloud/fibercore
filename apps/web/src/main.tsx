import { Fragment, StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { ApiError } from './lib/api.ts';
import { SessionProvider, useSession } from './lib/session.tsx';
import { RealtimeProvider } from './lib/realtime.tsx';
import { router } from './router.tsx';
import { Restricted } from './routes/restricted.tsx';
import { SignedOut } from './routes/auth.tsx';
import { resolveLocale, setLocale } from './lib/i18n.ts';
import { registerServiceWorker } from './lib/pwa.ts';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      gcTime: 5 * 60_000, // bounded cache for all-day NOC sessions (§13)
      refetchOnWindowFocus: true,
      // 429: wait as long as the server asks, twice at most; other client errors are final.
      retry: (n, e) => (e instanceof ApiError && e.status === 429 ? n < 2 : !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 2),
      retryDelay: (n, e) => (e instanceof ApiError && e.status === 429 ? Math.min(30, Number(e.problem.retry_after) || 2) * 1000 : Math.min(1000 * 2 ** n, 30_000)),
    },
  },
});

/** The language to show: the user's saved choice, else this browser's last choice, else the browser's languages (D135). */
function useLocale(saved: string | undefined): string | null {
  const want = resolveLocale(saved ?? localStorage.getItem('fc.locale'), navigator.languages);
  const [ready, setReady] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    setLocale(want).then(() => { if (on) setReady(want); }, () => { if (on) setReady('en'); });
    return () => { on = false; };
  }, [want]);
  return ready;
}

function App() {
  const { state, me } = useSession();
  const loc = useLocale(me?.locale);
  if (state === 'loading' || !loc) return <div className="boot" role="status">Loading FiberCore…</div>;
  // Changing language re-renders everything with the new catalog.
  return <Fragment key={loc}>{state === 'signed_out' ? <SignedOut /> : me?.restriction ? <Restricted kind={me.restriction} />
    : <RealtimeProvider enabled><RouterProvider router={router} /></RealtimeProvider>}</Fragment>;
}
registerServiceWorker();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SessionProvider><App /></SessionProvider>
    </QueryClientProvider>
  </StrictMode>,
);

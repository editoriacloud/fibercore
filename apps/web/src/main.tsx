import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { ApiError } from './lib/api.ts';
import { SessionProvider, useSession } from './lib/session.tsx';
import { RealtimeProvider } from './lib/realtime.tsx';
import { router } from './router.tsx';
import { Restricted } from './routes/restricted.tsx';
import { SignedOut } from './routes/auth.tsx';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      gcTime: 5 * 60_000, // bounded cache for all-day NOC sessions (§13)
      refetchOnWindowFocus: true,
      retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 2,
    },
  },
});

function App() {
  const { state, me } = useSession();
  if (state === 'loading') return <div className="boot" role="status">Loading FiberCore…</div>;
  if (state === 'signed_out') return <SignedOut />;
  if (me?.restriction) return <Restricted kind={me.restriction} />;
  return <RealtimeProvider enabled><RouterProvider router={router} /></RealtimeProvider>;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SessionProvider><App /></SessionProvider>
    </QueryClientProvider>
  </StrictMode>,
);

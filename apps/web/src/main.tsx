import './styles/index.css';
import { purgeTaskCopies } from './lib/taskCopy.js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';

purgeTaskCopies();
const queryClient = new QueryClient({
  defaultOptions: {
    // A write must fail at the point of action, never resume on reconnect.
    mutations: { networkMode: 'always', retry: false },
    queries: {
      retry: 1,
      staleTime: 15_000,
    },
  },
});

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing #root mount node');

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);

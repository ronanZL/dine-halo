import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IdentityApp } from './identity/IdentityApp.tsx'
import { App } from './App.tsx'
import './style.css'
const client = new QueryClient()
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    {new URLSearchParams(location.search).get('store') === '1' ? (
      <IdentityApp store />
    ) : new URLSearchParams(location.search).get('identity') === '1' ? (
      <IdentityApp />
    ) : (
      <App />
    )}
  </QueryClientProvider>,
)

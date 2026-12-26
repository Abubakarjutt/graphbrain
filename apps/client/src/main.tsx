import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { App } from './App'
import { startDataClient } from './data/client'
import { readConfig } from './data/config'
import { startTheme } from './lib/theme'
import { followUpdates, updateAtStart } from './lib/update'

startTheme()

if (!(await updateAtStart())) {
  startDataClient(readConfig(import.meta.env))
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </StrictMode>,
  )
  // Vite's dev server has no service worker.
  if (import.meta.env.PROD) void followUpdates()
}

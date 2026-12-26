import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { App } from './App'
import { startDataClient } from './data/client'
import { readConfig } from './data/config'
import { desktopTokens, followDeepLinks } from './lib/desktop'
import { startTheme } from './lib/theme'

startTheme()
startDataClient(readConfig(import.meta.env), desktopTokens())
followDeepLinks()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)

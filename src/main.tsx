import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { installConsoleLogger } from './utils/console-logger'
import App from './App.tsx'

installConsoleLogger()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

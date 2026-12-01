import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AccountGate } from './components/auth/AccountGate';
import { ErrorBoundary } from './components/diagnostics/ErrorBoundary';
import { installGlobalDiagnostics } from './lib/diagnostics';
import { App } from './App';
import './styles/index.css';

installGlobalDiagnostics();

createRoot(document.getElementById('root')!).render(
  <StrictMode><ErrorBoundary><AccountGate><App /></AccountGate></ErrorBoundary></StrictMode>,
);

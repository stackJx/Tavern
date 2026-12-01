import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AccountGate } from './components/auth/AccountGate';
import { App } from './App';
import './styles/index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode><AccountGate><App /></AccountGate></StrictMode>,
);

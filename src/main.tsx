import React from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { startSync } from './sync';
import './styles.css';

registerSW({ immediate: true });

startSync();
// Ask the browser not to clear offline data when the phone is short of space. It may refuse; Support info shows the answer.
void navigator.storage?.persist?.().catch(() => undefined);
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

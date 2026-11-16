import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { outbox } from './outbox';
import { startSession } from './state/session';
import { installRejectionHandler } from './state/draft';
import './theme.css';

startSession();
installRejectionHandler();
outbox.start();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import App from '../App';
import ErrorBoundary from '../ErrorBoundary';

/**
 * Entry point of the desktop build: the same editor, mounted with the window menu
 * (File ▸ new / open / save / exit, Settings ▸ application settings).
 */
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App variant="desktop" />
    </ErrorBoundary>
  </StrictMode>
);

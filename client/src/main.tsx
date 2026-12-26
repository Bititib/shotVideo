import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './stores/themeStore';
import App from './App';
import './index.css';

// Load preloaded MiSans font stylesheets without inline onload handlers (CSP-safe).
const MISANS_WEIGHTS = ['Regular', 'Medium', 'Semibold', 'Bold'] as const;
if (typeof document !== 'undefined') {
  for (const weight of MISANS_WEIGHTS) {
    const href = `https://cdn.jsdelivr.net/npm/misans@4.0.0/lib/Normal/MiSans-${weight}.min.css`;
    if (!document.querySelector(`link[rel="stylesheet"][href="${href}"]`)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      document.head.appendChild(link);
    }
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);

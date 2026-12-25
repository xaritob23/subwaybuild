import { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from './i18n';

/** Never show a silent white screen: if rendering throws, show the error and recovery actions. */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Metro Timeline Studio crashed:', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div style={{ display: 'flex', minHeight: '100vh', alignItems: 'center', justifyContent: 'center', padding: 24, boxSizing: 'border-box', background: '#f4f4f1', color: '#16181c', fontFamily: 'system-ui, sans-serif' }}>
        <div style={{ width: '100%', maxWidth: 560, padding: '26px 28px', borderRadius: 16, background: '#fff', border: '1px solid #e3e3e0', boxShadow: '0 12px 40px rgba(0,0,0,.08)' }}>
          <h1 style={{ margin: '0 0 8px', fontSize: 19 }}>🚇 {t('Something went wrong')}</h1>
          <p style={{ margin: '0 0 12px', fontSize: 13.5, lineHeight: 1.55, color: '#4b5563' }}>{t('The app failed to start. The error text below tells why.')}</p>
          <pre style={{ margin: '0 0 14px', padding: '10px 12px', borderRadius: 8, background: '#f6f6f7', color: '#991b1b', fontSize: 12, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 180, overflow: 'auto' }}>{error.message || String(error)}</pre>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button onClick={() => window.location.reload()} style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: '#0b5fd1', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>{t('Reload')}</button>
            <button onClick={() => { try { localStorage.clear(); } catch { /* ignore */ } window.location.reload(); }}
              style={{ padding: '8px 16px', borderRadius: 8, border: '1px solid #d6d6d2', background: '#fff', color: '#16181c', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>{t('Reset local settings')}</button>
          </div>
        </div>
      </div>
    );
  }
}

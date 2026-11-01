import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';

class ErrorBoundary extends React.Component<React.PropsWithChildren, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <main style={{ padding: 40, color: '#eee', background: '#171715', minHeight: '100vh' }}><h1>界面加载遇到问题</h1><p>请重新打开应用。已保存的会话保留在本地。</p><button onClick={() => window.location.reload()}>重新加载</button></main> : this.props.children;
  }
}
createRoot(document.getElementById('root')!).render(<ErrorBoundary><App /></ErrorBoundary>);

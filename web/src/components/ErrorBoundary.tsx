import { Component, type ReactNode } from 'react';
export default class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <div className="splash" role="alert"><h1>页面加载出了点问题</h1><p>已保存的对话仍在服务器上。重新加载后可以继续使用。</p><button className="btn primary" onClick={() => window.location.reload()}>重新加载</button></div>;
    return this.props.children;
  }
}

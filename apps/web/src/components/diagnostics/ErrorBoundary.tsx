import { AlertTriangle, Check, Copy, Home, RotateCw } from 'lucide-react';
import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { copyText } from '../../lib/actions';
import { captureClientError, formatLocalAiReport } from '../../lib/diagnostics';
import { useUI } from '../../stores/ui.store';
import { isModuleLoadError } from '../../lib/module-load';
import { Button } from '../ui';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  componentStack: string;
  copied: boolean;
  copyFailed: boolean;
}

/** Top-level React error boundary with instant local AI report copy and safe recovery. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    error: null,
    componentStack: '',
    copied: false,
    copyFailed: false,
  };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error, copied: false, copyFailed: false };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const componentStack = info.componentStack?.slice(0, 2000) ?? '';
    this.setState({ componentStack });
    captureClientError({
      level: 'fatal',
      source: 'client_render',
      code: 'REACT_RENDER_ERROR',
      message: error.message || '页面渲染发生异常',
      stack: error.stack ?? null,
      route: typeof location !== 'undefined' ? location.pathname : '/',
      context: { componentStack },
    });
  }

  private handleCopy = async () => {
    const { error, componentStack } = this.state;
    const baseReport = formatLocalAiReport(error);
    const fullReport = componentStack
      ? `${baseReport}\n\n## React 组件堆栈\n\`\`\`\n${componentStack}\n\`\`\``
      : baseReport;
    try {
      await copyText(fullReport);
      this.setState({ copied: true, copyFailed: false });
    } catch {
      this.setState({ copied: false, copyFailed: true });
    }
  };

  private handleResetHome = () => {
    if (typeof window !== 'undefined') {
      try {
        useUI.getState().navigate('chats', '', true);
      } catch {
        history.replaceState(null, '', '/');
      }
    }
    this.setState({ error: null, componentStack: '', copied: false, copyFailed: false });
  };

  render() {
    const { error, componentStack, copied, copyFailed } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="diag-crash-screen" role="alert">
        <section className="diag-crash-card panel stack">
          <div className="diag-crash-header">
            <span className="diag-crash-icon" aria-hidden="true">
              <AlertTriangle size={24} />
            </span>
            <div>
              <h1>{isModuleLoadError(error.message) ? '页面资源加载失败' : '界面遇到未预期错误'}</h1>
              <p className="muted">
                {isModuleLoadError(error.message)
                  ? '应用更新或网络中断可能导致旧页面分包无法加载。请复制调试报告后重新加载页面；已保存的草稿不会丢失，尚未同步的编辑请先保留。不会自动刷新或重试生成。'
                  : '已自动收集故障快照与操作面包屑。你可以立即复制 AI 调试报告用于排查，或尝试返回首页。'}
              </p>
            </div>
          </div>

          <div className="diag-crash-summary">
            <strong className="break-text">{error.message || '未知渲染错误'}</strong>
          </div>

          <div className="toolbar">
            <Button variant="primary" onClick={() => void this.handleCopy()}>
              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              <span>{copied ? '已复制 AI 调试报告' : '一键复制 AI 调试报告'}</span>
            </Button>
            <Button variant="secondary" onClick={() => location.reload()}>
              <RotateCw aria-hidden="true" />
              <span>重新加载页面</span>
            </Button>
            <Button variant="ghost" onClick={this.handleResetHome}>
              <Home aria-hidden="true" />
              <span>返回首页</span>
            </Button>
          </div>

          {copyFailed && (
            <p className="auth-error">自动复制失败，请展开下方堆栈后手动选择复制。</p>
          )}

          <details className="diag-crash-details">
            <summary>查看脱敏错误堆栈与组件调用栈</summary>
            <div className="stack diag-crash-stacks">
              {error.stack && (
                <div>
                  <div className="diag-stack-label">Error Stack</div>
                  <pre className="diag-stack mono">{error.stack}</pre>
                </div>
              )}
              {componentStack && (
                <div>
                  <div className="diag-stack-label">Component Stack</div>
                  <pre className="diag-stack mono">{componentStack}</pre>
                </div>
              )}
            </div>
          </details>
        </section>
      </div>
    );
  }
}

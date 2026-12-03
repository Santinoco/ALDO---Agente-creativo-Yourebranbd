// If a visualization fails while drawing a turn, the rest of the screen
// (chat included) keeps working and the error is shown with a button to retry.

import { Component, type ReactNode } from "react";

export default class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: unknown }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidUpdate(prev: { resetKey?: unknown }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="grid h-full place-items-center rounded-3xl border border-bad/40 bg-ink-900 text-stone-200 p-6 text-center">
        <div>
          <p className="mb-1 text-sm text-bad">No se pudo dibujar este turno.</p>
          <p className="mb-3 font-mono text-[11px] text-slate-500">{this.state.error.message}</p>
          <button onClick={() => this.setState({ error: null })} className="rounded-full border border-ink-600 px-3 py-1 text-[12px] text-slate-200 hover:bg-white/5">
            Reintentar
          </button>
        </div>
      </div>
    );
  }
}

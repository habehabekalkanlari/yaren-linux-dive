import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { name: string; children: ReactNode };
type State = { error: Error | null };

/** Pencere/bileşen hatasını yakalar: tüm arayüzün boş ekrana düşmesini engeller. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[ui] ${this.props.name} hatası:`, error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div
        role="alert"
        className="card p-4 m-4 flex flex-col gap-2 max-w-lg"
        style={{ background: "#2c2c2c", color: "#ebebeb", border: "1px solid #383838" }}
      >
        <div className="font-medium">Beklenmeyen arayüz hatası ({this.props.name})</div>
        <div className="mono text-[12px]" style={{ color: "#9a9a9a", wordBreak: "break-word" }}>
          {this.state.error.message || "Bilinmeyen hata"}
        </div>
        <div className="flex gap-2 mt-1">
          <button className="btn" onClick={() => this.setState({ error: null })}>
            Yeniden Dene
          </button>
          <button className="btn" onClick={() => location.reload()}>
            Sayfayı Yenile
          </button>
        </div>
      </div>
    );
  }
}

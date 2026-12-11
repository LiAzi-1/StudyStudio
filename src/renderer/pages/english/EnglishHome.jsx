import React from "react";
import TranslationReview from "../TranslationReview.jsx";
import "./english-home.css";

class EnglishBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("[EnglishHome] 渲染失败:", error, info?.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    const message = this.state.error?.message || String(this.state.error);
    return (
      <div className="eh-crash">
        <h2>英语学习插件暂时无法渲染</h2>
        <p>错误：{message}</p>
        <p className="eh-muted">可先点「重新校验」；仍失败时到「设置 → 存储」确认插件目录可用。</p>
        <div className="eh-crash-actions">
          <button
            type="button"
            className="eh-btn"
            onClick={() => {
              navigator.clipboard?.writeText(`[english-learning] ${message}`);
            }}
          >
            复制诊断信息
          </button>
          <button type="button" className="eh-btn eh-btn-ghost" onClick={() => this.setState({ error: null })}>
            重试渲染
          </button>
        </div>
      </div>
    );
  }
}

export default function EnglishHome({ entry }) {
  return (
    <EnglishBoundary>
      <div className="eh-page">
        <TranslationReview entry={entry} />
      </div>
    </EnglishBoundary>
  );
}
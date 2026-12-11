import React from 'react';
import RichQuestionContent from '../components/RichQuestionContent.jsx';

function Text({ value }) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const paragraphs = text.split(/\n{2,}/).filter(Boolean);
  return (
    <>
      {paragraphs.map((paragraph, index) => (
        <RichQuestionContent key={index} value={paragraph} className="m-rich-text" />
      ))}
    </>
  );
}

function TextList({ label, value }) {
  const items = Array.isArray(value) ? value : (value ? [value] : []);
  const filtered = items.map((item) => String(item ?? '').trim()).filter(Boolean);
  if (!filtered.length) return null;
  return (
    <section className="m-result-block">
      <div className="m-result-label">{label}</div>
      <ul className="m-result-list">
        {filtered.map((item, index) => (
          <li key={index}><Text value={item} /></li>
        ))}
      </ul>
    </section>
  );
}

function KeyValue({ label, value }) {
  if (value == null || value === '') return null;
  if (Array.isArray(value)) return <TextList label={label} value={value} />;
  if (typeof value === 'object') {
    return (
      <section className="m-result-block">
        <div className="m-result-label">{label}</div>
        <details className="m-details">
          <summary>查看结构化数据</summary>
          <pre className="m-result-pre">{JSON.stringify(value, null, 2)}</pre>
        </details>
      </section>
    );
  }
  return (
    <section className="m-result-block">
      <div className="m-result-label">{label}</div>
      <div className="m-result-value"><Text value={value} /></div>
    </section>
  );
}

function Steps({ steps }) {
  if (!Array.isArray(steps) || !steps.length) return null;
  return (
    <section className="m-result-block">
      <div className="m-result-label">步骤</div>
      <div className="m-result-steps">
        {steps.map((step, index) => (
          <div key={index} className="m-result-step">
            <div className="m-result-step-title">{step.title || `步骤 ${index + 1}`}</div>
            {step.detail ? <div className="m-result-step-detail"><Text value={step.detail} /></div> : null}
            {step.formula ? <div className="m-result-formula"><Text value={step.formula} /></div> : null}
            {step.value != null ? <div className="m-result-step-value"><Text value={step.value} /></div> : null}
          </div>
        ))}
      </div>
    </section>
  );
}

const HANDLED = new Set([
  'summary', 'steps', 'result', 'assumptions', 'ambiguities', 'warnings',
  'ir', 'kind', 'mode', 'title', 'ok', 'code', 'error',
]);

export default function PluginResult({ data }) {
  const result = data && data.result !== undefined ? data.result : data;
  if (result == null) return null;

  if (typeof result !== 'object') {
    return <div className="m-result-view"><Text value={result} /></div>;
  }

  const extras = Object.keys(result).filter((key) => (
    !HANDLED.has(key) && result[key] !== undefined && result[key] !== null
  ));

  return (
    <div className="m-result-view">
      {result.title ? <div className="m-result-title"><Text value={result.title} /></div> : null}
      <TextList label="摘要" value={result.summary} />
      <Steps steps={result.steps} />
      {result.result !== undefined ? <KeyValue label="计算结果" value={result.result} /> : null}
      <TextList label="假设" value={result.assumptions} />
      <TextList label="歧义 / 待确认" value={result.ambiguities} />
      <TextList label="提示" value={result.warnings} />
      {extras.map((key) => <KeyValue key={key} label={key} value={result[key]} />)}
      {result.ir ? (
        <details className="m-details">
          <summary>结构化数据（IR）</summary>
          <pre className="m-result-pre">{JSON.stringify(result.ir, null, 2)}</pre>
        </details>
      ) : null}
    </div>
  );
}
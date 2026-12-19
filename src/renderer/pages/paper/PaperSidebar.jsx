import React from "react";
import MarkDetail from "./MarkDetail.jsx";
import SentenceList from "./SentenceList.jsx";
import { repairSpacing } from "../../../shared/paperSpacing.mjs";

const CATEGORY_LABELS = { new: "生词", rare: "熟词僻义", writing: "写作词汇", read: "阅读标记" };

export default function PaperSidebar({
  paperId,
  marks = [],
  activeMark = null,
  open = false,
  docked = false,
  sentencesRefresh = 0,
  onSelect,
  onSaved,
  onRemoved,
  onOpenSentence,
  onChanged,
  onStartPractice,
  onClose,
}) {
  return (
    <>
      {open && !docked ? <div className="tr-drawer-mask paper-side-mask" onClick={onClose} /> : null}
      <aside
        className={`paper-side paper-reader-side ${open ? "is-open" : ""} ${docked ? "is-docked" : ""}`}
        role="complementary"
        aria-label="阅读侧栏"
      >
        <div className="paper-side-sec">
          <h3 className="paper-side-title">标记详情 <span>{marks.length} 个标记</span></h3>
          <MarkDetail mark={activeMark} onSaved={onSaved} onRemoved={onRemoved} onOpenSentence={onOpenSentence} onChanged={onChanged} />
        </div>

        <div className="paper-side-sec">
          <h3 className="paper-side-title">长难句 <span>勾画后在此查看</span></h3>
          <SentenceList
            paperId={paperId}
            refreshToken={sentencesRefresh}
            onOpen={onOpenSentence}
            onPractice={(sentence) => onStartPractice?.(sentence)}
          />
        </div>

        <div className="paper-side-sec">
          <h3 className="paper-side-title">练习 <span>英译中 · 不写复习队列</span></h3>
          <div className="paper-side-empty">练习记录独立保存，不影响卡片复习与判分。</div>
          <div className="paper-detail-actions" style={{ marginTop: 8 }}>
            <button type="button" className="tw-btn" onClick={() => onStartPractice?.(null)}>开始练习</button>
          </div>
        </div>

        <div className="paper-side-sec">
          <h3 className="paper-side-title">本批标记 <span>仅已加载段落</span></h3>
          {marks.length ? (
            <div className="paper-mark-list">
              {marks.map((mark) => (
                <button
                  key={mark.id}
                  type="button"
                  className={`paper-mark-row is-${mark.category} ${activeMark?.id === mark.id ? "active" : ""}`}
                  onClick={() => onSelect?.(mark)}
                  aria-label={`${CATEGORY_LABELS[mark.category] || "生词"}：${repairSpacing(mark.text)}${mark.cardId ? "，已入库" : ""}`}
                >
                  <i />
                  <span className="paper-mark-text">{repairSpacing(mark.text)}</span>
                  {mark.cardId
                    ? <span className="paper-mark-linked">已入库</span>
                    : <span className="paper-mark-cat">{CATEGORY_LABELS[mark.category] || "生词"}</span>}
                  {mark.markKind === "sentence" ? <span className="paper-mark-cat">长难句</span> : null}
                </button>
              ))}
            </div>
          ) : (
            <div className="paper-side-empty">暂无标记。选中原文后在浮动工具条里选择分类。</div>
          )}
        </div>
      </aside>
    </>
  );
}
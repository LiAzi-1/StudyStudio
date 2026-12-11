import React from 'react';
import { DialogProvider } from '../../components/DialogProvider.jsx';
import ExamRoom from '../../pages/ExamRoom.jsx';
import ExamResult from '../../pages/ExamResult.jsx';

/**
 * 平板全屏考试层：与桌面 App.jsx 的三个全屏分支完全一致
 * （整卷/看题 exam、专项 practice-exam、结果 result）。
 * 由 TabletApp 在 flow.examPhase 非空时替代 TabletShell 渲染。
 */
export default function ExamDesktop({ flow }) {
  if (flow.examPhase === 'result' && flow.examResult) {
    return (
      <div className="app">
        <DialogProvider>
          <div className="page-view is-fullscreen">
            <ExamResult
              result={flow.examResult}
              onBack={flow.backToList}
              onRedoWrong={(next) => flow.redoWrongFromResult(next || flow.examResult)}
              onPracticeWeak={flow.practiceWeakFromResult}
              onAskAI={(question, extra) => (question ? flow.askAIFromExam(question, extra) : flow.askAIFromResult(flow.examResult))}
            />
          </div>
        </DialogProvider>
      </div>
    );
  }

  if (flow.examPhase === 'exam' && flow.currentPaperId) {
    return (
      <div className="app">
        <DialogProvider>
          <div className="page-view is-fullscreen">
            <ExamRoom
              paperId={flow.currentPaperId}
              config={flow.practiceConfig}
              resumeRecord={flow.examResumeRecord}
              onFinish={flow.finishExam}
              onExit={flow.exitExam}
              onAskAI={flow.askAIFromExam}
              onSwitchToPractice={() => flow.switchExamToPractice(flow.practiceConfig?.title || '')}
            />
          </div>
        </DialogProvider>
      </div>
    );
  }

  if (flow.examPhase === 'practice-exam' && flow.practiceQuestions) {
    return (
      <div className="app">
        <DialogProvider>
          <div className="page-view is-fullscreen">
            <ExamRoom
              questions={flow.practiceQuestions}
              config={flow.practiceConfig}
              resumeRecord={flow.examResumeRecord}
              onFinish={flow.finishExam}
              onAskAI={flow.askAIFromExam}
              onExit={flow.exitPractice}
            />
          </div>
        </DialogProvider>
      </div>
    );
  }

  return null;
}

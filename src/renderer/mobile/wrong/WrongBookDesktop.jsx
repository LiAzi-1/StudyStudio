import React from 'react';
import '../../styles.css';
import { DialogProvider } from '../../components/DialogProvider.jsx';
import WrongBook from '../../pages/WrongBook.jsx';
import { installWrongBridge } from './wrongBridge.js';

// 模块加载即安装 window.openexam.db / review 桥
installWrongBridge();

/**
 * 平板「错题本」：直接复用桌面 WrongBook 页面（951 行），
 * 数据经互通 HTTP 与桌面同源；错题重做走 useExamFlow，问 AI 写入上下文后切到 AI 助教。
 */
export default function WrongBookDesktop({ flow, onNavigate }) {
  return (
    <DialogProvider>
      <WrongBook
        onRedo={flow?.startWrongRedo}
        onOpenEnglishWrong={() => onNavigate?.('english')}
        onAskAI={(item) => flow?.askAIFromExam({
          id: item.question_id || item.id,
          category: item.category,
          sub_category: item.sub_category,
          content: item.content,
          options: item.options,
          answer: item.answer || item.correct_answer,
          answer_images: item.answer_images ?? item.answerImages ?? [],
          figure: item.figure ?? item.figures ?? [],
          images: item.images ?? [],
          material_html: item.material_html ?? '',
          content_html: item.content_html ?? '',
          analysis: item.analysis,
          user_answer: item.user_answer,
        }, { paperTitle: item.paper_title || '', subjectId: item.subject_id || item.subjectId || '', prompt: '请讲解这道错题：指出我错在哪、正确思路是什么、再给一个变式。' })}
      />
    </DialogProvider>
  );
}

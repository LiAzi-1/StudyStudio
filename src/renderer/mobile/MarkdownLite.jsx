import React from 'react';
import RichQuestionContent from '../components/RichQuestionContent.jsx';
import { parseMarkdownBlocks, inlineMarkup } from './markdown.mjs';

export default function MarkdownLite({ text }) {
  const blocks = parseMarkdownBlocks(text);

  return (
    <div className="m-md">
      {blocks.map((block, index) => {
        if (block.type === 'heading') {
          return (
            <RichQuestionContent
              key={index}
              className={`m-md-h m-md-h${block.level}`}
              value={inlineMarkup(block.text)}
            />
          );
        }
        if (block.type === 'ul' || block.type === 'ol') {
          const ListTag = block.type === 'ul' ? 'ul' : 'ol';
          return (
            <ListTag key={index} className="m-md-list">
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>
                  <RichQuestionContent value={inlineMarkup(item)} />
                </li>
              ))}
            </ListTag>
          );
        }
        if (block.type === 'quote') {
          return (
            <blockquote key={index} className="m-md-quote">
              <RichQuestionContent value={inlineMarkup(block.text)} />
            </blockquote>
          );
        }
        if (block.type === 'code') {
          return (
            <pre key={index} className="m-md-pre">
              <code>{block.text}</code>
            </pre>
          );
        }
        return (
          <RichQuestionContent key={index} className="m-md-p" value={inlineMarkup(block.text)} />
        );
      })}
    </div>
  );
}
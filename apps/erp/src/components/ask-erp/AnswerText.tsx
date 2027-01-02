/** The model writes light markdown: show its bold, headings and bullets, and leave everything else as the text it is (React escapes it; no HTML is built). */
export function AnswerText({ text }: { text: string }) {
  return text.split('\n').map((line, i) => {
    const heading = /^#{1,6}\s+(.+)$/.exec(line)?.[1];
    const shown = heading ? `**${heading.replaceAll('**', '')}**` : line.replace(/^(\s*)[-*]\s+/, '$1• ');
    return (
      <span key={i}>
        {i > 0 ? '\n' : null}
        {shown.split(/\*\*(.+?)\*\*/g).map((part, j) => (j % 2 === 1 ? <strong key={j}>{part}</strong> : part))}
      </span>
    );
  });
}

const SUGGESTED = [
  'What does this repository mainly do?',
  'What changed most recently?',
  'What are the main themes in recent PRs?',
  'What issues are most commonly discussed?',
  'Which files are frequently changed?',
  'How do I get started with this project?',
];

interface SuggestedQuestionsProps {
  onSelect: (question: string) => void;
  disabled?: boolean;
}

export default function SuggestedQuestions({ onSelect, disabled }: SuggestedQuestionsProps) {
  return (
    <ul className="grid gap-x-6 sm:grid-cols-2">
      {SUGGESTED.map((q) => (
        <li key={q} className="border-b border-border-default">
          <button
            onClick={() => onSelect(q)}
            disabled={disabled}
            className="w-full py-3 text-left text-sm text-text-secondary transition-colors hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            {q}
          </button>
        </li>
      ))}
    </ul>
  );
}

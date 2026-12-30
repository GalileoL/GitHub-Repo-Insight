import { useState, useCallback, useId } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { parseRepoInput } from '../../utils/validators';

export function SearchBar() {
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const navigate = useNavigate();
  const errorId = useId();

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      setError('');

      const parsed = parseRepoInput(input);
      if (!parsed) {
        setError('Enter a valid owner/repo or GitHub URL');
        return;
      }

      const { owner, repo } = parsed;
      const slug = `${owner}/${repo}`;

      // Save to recent history
      const history = JSON.parse(localStorage.getItem('repo-history') || '[]') as string[];
      const updated = [slug, ...history.filter((h) => h !== slug)].slice(0, 10);
      localStorage.setItem('repo-history', JSON.stringify(updated));

      navigate(`/repo/${owner}/${repo}`);
    },
    [input, navigate],
  );

  return (
    <form onSubmit={handleSubmit} className="w-full" role="search">
      <div className="flex h-12 items-center rounded-xl border border-border-strong bg-bg-surface p-1 pl-4 transition-colors focus-within:border-accent">
        <Search className="size-[18px] shrink-0 text-text-muted" strokeWidth={1.5} aria-hidden="true" />
        <input
          type="text"
          value={input}
          onChange={(e) => { setInput(e.target.value); setError(''); }}
          placeholder="owner/repo or GitHub URL"
          aria-label="Repository"
          aria-invalid={!!error}
          aria-describedby={error ? errorId : undefined}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="h-full min-w-0 flex-1 bg-transparent px-3 text-base text-text-primary outline-none placeholder:text-text-muted"
        />
        <button type="submit" className="btn btn-primary h-full">
          Open
        </button>
      </div>
      {error && <p id={errorId} className="mt-2 text-sm text-danger" role="alert">{error}</p>}
    </form>
  );
}

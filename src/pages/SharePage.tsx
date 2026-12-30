import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import AnswerCard from '../features/rag/components/AnswerCard';
import SourceList from '../features/rag/components/SourceList';
import type { Source } from '../features/rag/types';

interface ShareEntry {
  id: string;
  repo: string;
  question: string;
  answer: string;
  sources: Source[];
  createdAt: number;
}

export default function SharePage() {
  const { id } = useParams();
  const [entry, setEntry] = useState<ShareEntry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!id) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    setError(null);

    fetch(`/api/rag/share/${id}`)
      .then(async (res) => {
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error ?? 'Failed to load share');
        }
        return res.json();
      })
      .then((data) => setEntry(data))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [id]);

  if (!id) {
    return <ShareMessage title="This share link is not valid" detail="The address has no answer id in it" />;
  }

  if (loading) {
    return (
      <p className="mx-auto max-w-3xl px-4 pt-16 text-sm text-text-muted sm:px-6" role="status">
        Loading the shared answer
      </p>
    );
  }

  if (error) {
    return <ShareMessage title="This answer could not be loaded" detail={error} />;
  }

  if (!entry) return null;

  return (
    <div className="mx-auto max-w-3xl px-4 pt-10 pb-16 sm:px-6">
      <h1 className="text-[28px] leading-9 font-medium text-pretty break-words text-text-primary">{entry.question}</h1>
      <p className="mt-3 text-[13px] leading-5 text-text-muted">
        Shared answer about{' '}
        <Link to={`/repo/${entry.repo}`} className="text-text-secondary underline hover:text-text-primary">
          {entry.repo}
        </Link>
        , {new Date(entry.createdAt).toLocaleString()}
      </p>

      <div className="mt-8 space-y-4">
        <AnswerCard answer={entry.answer} isLoading={false} />
        {entry.sources?.length > 0 && <SourceList sources={entry.sources} />}
      </div>
    </div>
  );
}

function ShareMessage({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="mx-auto max-w-3xl px-4 pt-16 sm:px-6">
      <h1 className="text-[28px] leading-9 font-medium text-text-primary">{title}</h1>
      <p className="mt-2 text-[15px] leading-6 text-text-secondary">{detail}</p>
      <Link to="/" className="btn btn-secondary mt-6">
        Go to the home page
      </Link>
    </div>
  );
}

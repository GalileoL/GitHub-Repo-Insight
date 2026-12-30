import { useParams, Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import AskRepoPanel from '../features/rag/components/AskRepoPanel';

export default function AnalyzePage() {
  const { owner = '', repo = '' } = useParams<{ owner: string; repo: string }>();

  return (
    <div className="mx-auto max-w-3xl px-4 pt-8 pb-16 sm:px-6">
      <Link to={`/repo/${owner}/${repo}`} className="btn-quiet mb-6 -ml-2 max-w-full">
        <ArrowLeft className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
        <span className="truncate">{owner}/{repo}</span>
      </Link>

      <AskRepoPanel owner={owner} repo={repo} />
    </div>
  );
}

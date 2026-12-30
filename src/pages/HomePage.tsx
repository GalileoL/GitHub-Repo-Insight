import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import { SearchBar } from '../components/common/SearchBar';
import { ContributionGrid } from '../components/charts/ContributionGrid';
import { EXAMPLE_REPOS } from '../constants';
import { REACT_ACTIVITY, REACT_ACTIVITY_TOTAL } from '../constants/react-activity';

function getStoredHistory(): string[] {
  try { return JSON.parse(localStorage.getItem('repo-history') || '[]'); }
  catch { return []; }
}

export default function HomePage() {
  const [history, setHistory] = useState<string[]>(getStoredHistory);
  const total = useMemo(() => REACT_ACTIVITY_TOTAL.toLocaleString('en-US'), []);

  const clearHistory = () => {
    localStorage.removeItem('repo-history');
    setHistory([]);
  };

  return (
    <div className="mx-auto max-w-7xl px-4 pt-12 pb-16 sm:px-6 sm:pt-20 lg:px-8">
      <div className="max-w-2xl">
        <h1 className="text-4xl leading-[1.08] font-medium tracking-[-0.02em] text-balance text-text-primary sm:text-[56px] sm:leading-[1.05] sm:tracking-[-0.03em]">
          Read a repository by its history
        </h1>
        <p className="mt-5 max-w-xl text-lg leading-7 text-pretty text-text-secondary">
          See who builds it, how often it changes and what shipped, then ask questions answered from its own code, issues and pull requests
        </p>
        <div className="mt-8 max-w-xl">
          <SearchBar />
        </div>
      </div>

      <section className="panel mt-12 p-5 sm:mt-16 sm:p-6">
        <div className="mb-5 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <h2 className="text-base font-medium text-text-primary">
            <Link to="/repo/facebook/react" className="inline-flex items-center gap-1 hover:underline">
              facebook/react
              <ArrowUpRight className="size-4 text-text-muted" strokeWidth={1.5} aria-hidden="true" />
            </Link>
          </h2>
          <p className="text-[13px] leading-5 text-text-muted tabular-nums">{total} commits, January 1 to December 30, 2026</p>
        </div>
        <ContributionGrid data={REACT_ACTIVITY} label={`Calendar of ${total} commits to facebook/react from January 1 to December 30, 2026`} />
      </section>

      <div className="mt-12 flex flex-col gap-12 lg:flex-row lg:gap-16">
        <section className="min-w-0 flex-1">
          <h2 className="mb-2 text-base font-medium text-text-primary">Popular repositories</h2>
          <ul className="divide-y divide-border-default">
            {EXAMPLE_REPOS.map(({ owner, repo, description }) => (
              <li key={`${owner}/${repo}`}>
                <Link
                  to={`/repo/${owner}/${repo}`}
                  className="group flex flex-col gap-1 py-3 text-sm sm:flex-row sm:items-baseline sm:gap-6"
                >
                  <span className="shrink-0 font-medium text-text-primary group-hover:underline sm:w-52">
                    {owner}/{repo}
                  </span>
                  <span className="min-w-0 text-text-secondary">{description}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>

        {history.length > 0 && (
          <section className="lg:w-72">
            <div className="mb-2 flex h-6 items-center justify-between">
              <h2 className="text-base font-medium text-text-primary">Recent searches</h2>
              <button onClick={clearHistory} className="btn-quiet -mr-2">
                Clear
              </button>
            </div>
            <ul className="divide-y divide-border-default">
              {history.map((item) => (
                <li key={item}>
                  <Link
                    to={`/repo/${item}`}
                    className="block truncate py-3 text-sm text-text-secondary transition-colors hover:text-text-primary hover:underline"
                  >
                    {item}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

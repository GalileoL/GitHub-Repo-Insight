import { memo } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import dayjs from 'dayjs';
import { StatCard } from '../common/StatCard';
import { getLanguageColor } from '../../utils/transformers';
import type { GitHubRepo } from '../../types/github';

interface RepoOverviewProps {
  repo: GitHubRepo;
}

export const RepoOverview = memo(function RepoOverview({ repo }: RepoOverviewProps) {
  return (
    <header>
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-5">
        <div className="flex min-w-0 max-w-3xl items-start gap-4">
          <img src={repo.owner.avatar_url} alt="" className="size-10 shrink-0 rounded-lg bg-bg-elevated" />
          <div className="min-w-0">
            <h1 className="text-[28px] leading-10 font-medium break-words text-text-primary">{repo.full_name}</h1>
            {repo.description && (
              <p className="mt-1 text-[15px] leading-6 text-text-secondary">{repo.description}</p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] leading-5 text-text-muted">
              {repo.language && (
                <span className="flex items-center gap-2">
                  <span className="square" style={{ backgroundColor: getLanguageColor(repo.language) }} />
                  {repo.language}
                </span>
              )}
              {repo.license && <span>{repo.license.spdx_id}</span>}
              <span>
                Default branch <span className="font-mono">{repo.default_branch}</span>
              </span>
              <span>Created {dayjs(repo.created_at).format('MMM D, YYYY')}</span>
              <span>Updated {dayjs(repo.updated_at).fromNow()}</span>
              <a
                href={repo.html_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 transition-colors hover:text-text-primary"
              >
                GitHub
                <ArrowUpRight className="size-4" strokeWidth={1.5} aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>
        <Link to={`/repo/${repo.full_name}/analyze`} className="btn btn-primary max-sm:w-full">
          Ask this repository
        </Link>
      </div>

      {/* The 1px gaps show the panel's own colour, which draws the dividers. */}
      <dl className="mt-8 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border-default bg-border-default lg:grid-cols-4">
        <StatCard label="Stars" value={repo.stargazers_count} />
        <StatCard label="Forks" value={repo.forks_count} />
        <StatCard label="Watchers" value={repo.watchers_count} />
        <StatCard
          label={repo.open_issues_includes_prs ? 'Open issues and PRs' : 'Open issues'}
          value={repo.open_issues_count}
        />
      </dl>
    </header>
  );
});

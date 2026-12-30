import { Link, useLocation } from 'react-router-dom';
import { SearchBar } from '../components/common/SearchBar';

export default function NotFoundPage() {
  const { pathname } = useLocation();

  return (
    <div className="mx-auto max-w-3xl px-4 pt-16 pb-16 sm:px-6">
      <h1 className="text-[28px] leading-9 font-medium text-text-primary">This page does not exist</h1>
      <p className="mt-2 text-[15px] leading-6 text-text-secondary">
        There is nothing at <code className="font-mono text-sm break-all text-text-primary">{pathname}</code>
      </p>
      <Link to="/" className="btn btn-secondary mt-6">
        Go to the home page
      </Link>

      <section className="mt-12 max-w-xl">
        <h2 className="mb-3 text-base font-medium text-text-primary">Open a repository</h2>
        <SearchBar />
      </section>
    </div>
  );
}

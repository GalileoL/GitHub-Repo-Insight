/**
 * The root errorElement. It stands in for the whole layout, so it depends on no store, context
 * or lazy chunk. The home link is a plain anchor: a full page load also recovers from a chunk
 * that a newer deploy has removed.
 */
export default function RouteErrorPage() {
  return (
    <main className="mx-auto max-w-3xl px-4 pt-16 pb-16 sm:px-6">
      <h1 className="text-[28px] leading-9 font-medium text-text-primary">Something went wrong</h1>
      <p className="mt-2 text-[15px] leading-6 text-text-secondary">
        This page could not be shown. Reloading usually fixes it.
      </p>
      <div className="mt-6 flex flex-wrap gap-3">
        <button type="button" onClick={() => window.location.reload()} className="btn btn-primary">
          Reload the page
        </button>
        <a href="/" className="btn btn-secondary">
          Go to the home page
        </a>
      </div>
    </main>
  );
}

export type LoadingSkeletonVariant = 'block' | 'line-chart' | 'bar-list' | 'heatmap' | 'list';

interface LoadingSkeletonProps {
  className?: string;
  variant?: LoadingSkeletonVariant;
}

const LINE_HEIGHTS = [38, 55, 45, 72, 62, 80, 58, 70, 48, 65, 75, 42];
const BAR_WIDTHS = [90, 80, 72, 60, 48, 40, 28, 20];

/** Placeholders sit inside a card that already has a frame, so only `block` draws a surface. */
export function LoadingSkeleton({ className = 'h-80', variant = 'block' }: LoadingSkeletonProps) {
  return (
    <div className={`animate-pulse ${className}`} role="status" aria-label="Loading">
      <Shape variant={variant} />
    </div>
  );
}

function Shape({ variant }: { variant: LoadingSkeletonVariant }) {
  switch (variant) {
    case 'line-chart':
      return (
        <div className="flex h-full items-end gap-1 border-b border-border-default">
          {LINE_HEIGHTS.map((height, i) => (
            <div key={i} className="flex-1 rounded-t-sm bg-bg-elevated" style={{ height: `${height}%` }} />
          ))}
        </div>
      );
    case 'bar-list':
      return (
        <div className="flex h-full flex-col justify-between gap-5 py-2">
          {BAR_WIDTHS.map((width, i) => (
            <div key={i} className="h-3 rounded-sm bg-bg-elevated" style={{ width: `${width}%` }} />
          ))}
        </div>
      );
    case 'heatmap':
      return <div className="h-40 rounded-lg bg-bg-elevated" />;
    case 'list':
      return (
        <div className="flex h-full flex-col justify-between gap-5 py-2">
          {[60, 75, 50, 68, 55].map((width, i) => (
            <div key={i} className="space-y-2">
              <div className="h-3 w-20 rounded-sm bg-bg-elevated" />
              <div className="h-3 rounded-sm bg-bg-elevated" style={{ width: `${width}%` }} />
            </div>
          ))}
        </div>
      );
    case 'block':
      return <div className="panel h-full" />;
  }
}

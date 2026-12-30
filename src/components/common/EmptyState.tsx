interface EmptyStateProps {
  message: string;
}

export function EmptyState({ message }: EmptyStateProps) {
  return (
    <div className="flex items-center justify-center gap-2 py-12 text-sm text-text-muted">
      <span className="square bg-(--heatmap-empty)" />
      <p>{message}</p>
    </div>
  );
}

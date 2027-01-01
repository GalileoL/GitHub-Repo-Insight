import { CircleAlert } from 'lucide-react';
import { useAuthStore } from '../../store/auth';
import { SignInAgain } from './SignInAgain';

interface ErrorStateProps {
  message: string;
  isRateLimit?: boolean;
  onRetry?: () => void;
}

export function ErrorState({ message, isRateLimit, onRetry }: ErrorStateProps) {
  const isAuthenticated = !!useAuthStore((s) => s.user);

  return (
    <div className="flex flex-col items-center justify-center gap-4 py-12 text-center text-sm" role="alert">
      <div className="flex max-w-md flex-col items-center gap-2">
        <CircleAlert className="size-[18px] text-danger" strokeWidth={1.5} aria-hidden="true" />
        <p className="text-text-secondary">{message}</p>
        <SignInAgain message={message} />
        {isRateLimit && !isAuthenticated && (
          <p className="text-text-muted">
            Sign in with GitHub to raise the API limit from 60 to 5,000 requests an hour
          </p>
        )}
      </div>
      {onRetry && (
        <button onClick={onRetry} className="btn btn-secondary">
          Try again
        </button>
      )}
    </div>
  );
}

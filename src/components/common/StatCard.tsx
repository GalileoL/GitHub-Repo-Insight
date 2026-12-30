import { memo } from 'react';

interface StatCardProps {
  label: string;
  value: number;
}

export const StatCard = memo(function StatCard({ label, value }: StatCardProps) {
  return (
    <div className="bg-bg-surface p-5">
      <dt className="text-[13px] leading-5 text-text-secondary">{label}</dt>
      <dd className="mt-2 text-[28px] leading-8 font-medium text-text-primary tabular-nums">
        {value.toLocaleString('en-US')}
      </dd>
    </div>
  );
});

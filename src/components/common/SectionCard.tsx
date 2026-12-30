interface SectionCardProps {
  title: string;
  description?: string;
  children: React.ReactNode;
  className?: string;
}

export function SectionCard({ title, description, children, className = '' }: SectionCardProps) {
  return (
    <section className={`panel p-5 ${className}`}>
      <div className="mb-5 pr-10">
        <h2 className="text-base font-medium text-text-primary">{title}</h2>
        {description && <p className="mt-1 text-[13px] leading-5 text-text-muted">{description}</p>}
      </div>
      {children}
    </section>
  );
}

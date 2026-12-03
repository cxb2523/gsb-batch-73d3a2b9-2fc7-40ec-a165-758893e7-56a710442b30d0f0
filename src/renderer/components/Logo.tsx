import mark from '@/assets/logo-mark.png';

/** The AgentBase mark, tinted with the current text colour (the PNG is used as a mask). */
export function Logo({ size = 18, className = 'text-fg' }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 bg-current ${className}`}
      style={{
        width: size * (620 / 668),
        height: size,
        maskImage: `url(${mark})`,
        maskSize: 'contain',
        maskRepeat: 'no-repeat',
        maskPosition: 'center',
      }}
    />
  );
}

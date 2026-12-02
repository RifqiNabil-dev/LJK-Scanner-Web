interface BrandLogoProps {
  className?: string;
}

export function BrandLogo({ className = "size-8 shrink-0" }: BrandLogoProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 32 32"
      className={className}
      role="img"
      aria-label="Logo Ruang Koreksi"
    >
      <rect
        x=".5"
        y=".5"
        width="31"
        height="31"
        rx="8"
        fill="#24282D"
        stroke="#fff"
        strokeOpacity=".16"
      />
      <circle cx="11" cy="11" r="3.3" fill="none" stroke="#FFFFFF" strokeWidth="2" />
      <circle cx="21" cy="11" r="4.3" fill="#FF6B45" />
      <circle cx="11" cy="21" r="3.3" fill="none" stroke="#FFFFFF" strokeWidth="2" />
      <circle cx="21" cy="21" r="3.3" fill="none" stroke="#FFFFFF" strokeWidth="2" />
    </svg>
  );
}

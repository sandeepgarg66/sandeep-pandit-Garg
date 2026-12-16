import React, { useState, useEffect } from 'react';

export interface SafeAvatarProps {
  src?: string | null;
  alt: string;
  className?: string;
  fallbackText?: string;
  fallbackClassName?: string;
}

/**
 * Accessible Avatar component that guarantees:
 * 1. NEVER renders an <img> element with an empty, null, or whitespace-only src.
 * 2. Gracefully falls back to initials/badge if the image fails to load.
 * 3. Provides screen-reader accessible alt/aria-label in both image and fallback states.
 */
export const SafeAvatar: React.FC<SafeAvatarProps> = ({
  src,
  alt,
  className = 'w-8 h-8 rounded-full object-cover border border-white/10 shrink-0',
  fallbackText,
  fallbackClassName
}) => {
  const [loadFailed, setLoadFailed] = useState(false);

  const cleanSrc = typeof src === 'string' ? src.trim() : '';

  useEffect(() => {
    setLoadFailed(false);
  }, [cleanSrc]);

  const initial = (fallbackText || alt || 'U').trim().charAt(0).toUpperCase() || 'U';

  const defaultFallbackClass =
    fallbackClassName ||
    'w-8 h-8 rounded-full bg-[#FF8C32]/20 border border-[#FF8C32] text-[#FF8C32] text-xs font-extrabold flex items-center justify-center shrink-0 select-none';

  if (!cleanSrc || loadFailed) {
    return (
      <div
        role="img"
        aria-label={alt || 'User avatar'}
        className={defaultFallbackClass}
      >
        <span>{fallbackText || initial}</span>
      </div>
    );
  }

  return (
    <img
      src={cleanSrc}
      alt={alt || 'User avatar'}
      onError={() => setLoadFailed(true)}
      className={className}
    />
  );
};

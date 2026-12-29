import { createElement } from 'react';
import { Folder } from 'lucide-react';

import { SPACE_ICONS } from './spaceIconData';

const ICON_MAP = new Map(SPACE_ICONS.map((item) => [item.name, item.icon]));

/** Иконка пространства: lucide-иконка по имени, эмодзи или папка по умолчанию. */
export function SpaceIcon({
  icon,
  size = 14,
  className,
}: {
  icon: string | null | undefined;
  size?: number;
  className?: string;
}) {
  if (icon) {
    const iconComponent = ICON_MAP.get(icon);
    if (iconComponent) {
      return createElement(iconComponent, { size, className, 'aria-hidden': true });
    }
    return (
      <span className={className} style={{ fontSize: `${size}px`, lineHeight: 1 }} aria-hidden>
        {icon}
      </span>
    );
  }
  return <Folder size={size} className={className} aria-hidden />;
}

import { Pipe, PipeTransform } from '@angular/core';
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../../core/constants/time.constants';

/** "5m ago", or "5 minutes ago" in the long style. Posts older than 30 days show their date. */
@Pipe({ name: 'timeAgo', standalone: true, pure: true })
export class TimeAgoPipe implements PipeTransform {
  transform(dateStr: string | null | undefined, style: 'short' | 'long' = 'short'): string {
    if (!dateStr) return '';
    const diff = Date.now() - new Date(dateStr).getTime();
    if (Number.isNaN(diff) || diff < MINUTE_MS) return 'just now';
    const ago = (size: number, unit: string) => {
      const n = Math.floor(diff / size);
      return style === 'short' ? `${n}${unit[0]} ago` : `${n} ${unit}${n === 1 ? '' : 's'} ago`;
    };
    if (diff < HOUR_MS) return ago(MINUTE_MS, 'minute');
    if (diff < DAY_MS) return ago(HOUR_MS, 'hour');
    if (diff < 30 * DAY_MS) return ago(DAY_MS, 'day');
    return new Date(dateStr).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
  }
}

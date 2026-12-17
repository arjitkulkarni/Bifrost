import { Glyph } from '@/components/ui/Glyph';
import { buttonClass } from '@/components/ui/buttonClass';
import { useTheme } from './theme';

/** Light/dark switch. Uses the bare button classes so the landing header stays light. */
export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  const dark = theme === 'dark';
  const label = dark ? 'Switch to light theme' : 'Switch to dark theme';
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={toggle}
      className={buttonClass('ghost', 'icon-sm')}
    >
      <Glyph name={dark ? 'sun' : 'moon'} />
    </button>
  );
}

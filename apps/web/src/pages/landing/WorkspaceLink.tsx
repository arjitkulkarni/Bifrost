import { Link } from 'react-router';
import { preloadPage } from '@/app/pages';
import { sampleHref } from '@/app/workspaceChoice';
import { Glyph } from '@/components/ui/Glyph';
import { buttonClass, type ButtonVariant } from '@/components/ui/buttonClass';

const preload = () => preloadPage('overview');

/** The way into the product: the organisation of somebody with a session, or the sample. */
export function WorkspaceLink({
  own,
  variant = 'primary',
  size = 'md',
}: {
  own: boolean;
  variant?: ButtonVariant;
  /** The small one sits in the header, where a phone has room for two words. */
  size?: 'sm' | 'md';
}) {
  const label = own ? 'Open your workspace' : 'Open the sample workspace';
  return (
    <Link
      to={own ? '/app' : sampleHref()}
      onPointerEnter={preload}
      onFocus={preload}
      className={buttonClass(variant, size)}
    >
      {size === 'sm' ? (
        <>
          <span className="sm:hidden">{own ? 'Workspace' : 'Open sample'}</span>
          <span className="max-sm:hidden">{label}</span>
        </>
      ) : (
        label
      )}
      {size === 'md' && variant === 'primary' && <Glyph name="arrow" />}
    </Link>
  );
}

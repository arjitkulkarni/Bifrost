import { useEffect, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button, type ButtonProps } from './Button';
import { IconButton } from './IconButton';

export interface CopyButtonProps extends Pick<ButtonProps, 'size' | 'variant' | 'className'> {
  /** Text placed on the clipboard. */
  value: string;
  /** What is being copied, e.g. "commit SHA". Completes "Copy ..." for the accessible name. */
  what: string;
  /** Visible button text. Without it only the icon is drawn. */
  children?: ReactNode;
}

type Result = 'idle' | 'copied' | 'failed';

async function writeClipboard(value: string) {
  // The clipboard API is missing on plain http and rejects when permission is denied.
  if (!navigator.clipboard) throw new Error('Clipboard unavailable');
  await navigator.clipboard.writeText(value);
}

export function CopyButton({ value, what, children, size = 'sm', ...props }: CopyButtonProps) {
  const [result, setResult] = useState<Result>('idle');

  useEffect(() => {
    if (result === 'idle') return;
    const timer = setTimeout(() => setResult('idle'), 1800);
    return () => clearTimeout(timer);
  }, [result]);

  const copy = () =>
    void writeClipboard(value).then(
      () => setResult('copied'),
      () => setResult('failed'),
    );

  const icon =
    result === 'copied' ? <Check aria-hidden className="text-success-fg" /> : <Copy aria-hidden />;
  return (
    <>
      {children ? (
        <Button size={size} icon={icon} onClick={copy} {...props}>
          {result === 'copied' ? 'Copied' : result === 'failed' ? 'Copy failed' : children}
        </Button>
      ) : (
        <IconButton label={`Copy ${what}`} size={size} onClick={copy} {...props}>
          {icon}
        </IconButton>
      )}
      <span role="status" className="sr-only">
        {result === 'copied' && `Copied ${what}`}
        {result === 'failed' && `Could not copy ${what}. Select the text and copy it by hand.`}
      </span>
    </>
  );
}

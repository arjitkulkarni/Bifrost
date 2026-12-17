import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { IconButton, Input } from '@/components/ui';
import { cn } from '@/lib/cn';

export interface TokenInputProps {
  value: string;
  onValueChange: (value: string) => void;
}

/**
 * For a token of another service, inside a Field. It hides the characters like a password field
 * without being one. A browser would offer to save the token as the password for Bifröst, or fill
 * that password in here.
 */
export function TokenInput({ value, onValueChange }: TokenInputProps) {
  const [shown, setShown] = useState(false);
  return (
    <Input
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
      autoComplete="off"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      // Password managers that look at more than the type of a field.
      data-1p-ignore=""
      data-lpignore="true"
      className={cn('font-mono', !shown && '[-webkit-text-security:disc]')}
      trailing={
        <IconButton
          label={shown ? 'Hide the token' : 'Show the token'}
          size="sm"
          onClick={() => setShown(!shown)}
        >
          {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
        </IconButton>
      }
    />
  );
}

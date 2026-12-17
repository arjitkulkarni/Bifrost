import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { IconButton, Input, type InputProps } from '@/components/ui';

/** Password field with a reveal button, so a long password can be checked before submitting. */
export function PasswordInput(props: Omit<InputProps, 'type' | 'trailing'>) {
  const [visible, setVisible] = useState(false);
  return (
    <Input
      {...props}
      type={visible ? 'text' : 'password'}
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      trailing={
        <IconButton
          label={visible ? 'Hide password' : 'Show password'}
          size="sm"
          onClick={() => setVisible((v) => !v)}
        >
          {visible ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
        </IconButton>
      }
    />
  );
}

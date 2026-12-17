import { cloneElement, isValidElement, type ReactElement, type ReactNode, type Ref } from 'react';
import { cn } from '@/lib/cn';

/**
 * Renders a component's behaviour and styling on its child (`<Button asChild><Link /></Button>`).
 * A small local version of Radix's Slot, so that the landing page can use Button without
 * downloading Radix.
 */

type Props = Record<string, unknown>;

const isHandler = (key: string, value: unknown): value is (...args: unknown[]) => void =>
  /^on[A-Z]/.test(key) && typeof value === 'function';

function mergeRefs(a: unknown, b: unknown) {
  const refs = [a, b].filter(Boolean) as Ref<unknown>[];
  if (refs.length < 2) return refs[0];
  return (node: unknown) => {
    for (const ref of refs) {
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    }
  };
}

export function renderAsChild(
  child: ReactNode,
  props: Props,
  decorate: (inner: ReactNode) => ReactNode,
) {
  if (!isValidElement(child))
    throw new Error('asChild needs exactly one React element as its child');
  const element = child as ReactElement<Props>;
  const merged: Props = { ...props };
  for (const [key, value] of Object.entries(element.props)) {
    const own = props[key];
    if (key === 'className') merged[key] = cn(own as string, value as string);
    else if (key === 'style') merged[key] = { ...(own as object), ...(value as object) };
    else if (key === 'ref') merged[key] = mergeRefs(own, value);
    else if (isHandler(key, value) && isHandler(key, own)) {
      merged[key] = (...args: unknown[]) => {
        value(...args);
        own(...args);
      };
    } else merged[key] = value;
  }
  return cloneElement(element, merged, decorate(element.props.children as ReactNode));
}

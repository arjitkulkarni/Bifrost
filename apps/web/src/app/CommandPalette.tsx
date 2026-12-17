import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  Boxes,
  CornerDownLeft,
  GitPullRequest,
  LogIn,
  Moon,
  Route,
  Search,
  Sun,
  X,
} from 'lucide-react';
import { Dialog as Radix } from 'radix-ui';
import { useLocation, useNavigate } from 'react-router';
import { IconButton, Kbd, OVERLAY_CLASS } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useAuth } from './auth';
import { NAV_ITEMS } from './navigation';
import { authHref, sectionOf } from './redirect';
import { useTheme } from './theme';
import { useWorkspaceSearch } from './useWorkspaceSearch';

/**
 * Ctrl/Cmd+K. A combobox: focus stays in the input while arrow keys move an active option,
 * which is announced through aria-activedescendant.
 */

interface Command {
  id: string;
  group: string;
  label: string;
  detail?: string;
  icon: ReactNode;
  search: string;
  run: () => void;
}

const matches = (command: Command, words: string[]) =>
  words.every((word) => command.search.includes(word));

export default function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  // Set when a command navigates, so closing does not pull focus back to the old trigger.
  const navigated = useRef(false);
  return (
    <Radix.Root open={open} onOpenChange={onOpenChange}>
      <Radix.Portal>
        <Radix.Overlay className={OVERLAY_CLASS} />
        <Radix.Content
          aria-describedby={undefined}
          onOpenAutoFocus={() => (navigated.current = false)}
          onCloseAutoFocus={(e) => navigated.current && e.preventDefault()}
          className="fixed inset-x-3 top-[max(0.75rem,12vh)] z-50 mx-auto flex max-h-[min(30rem,76dvh)] max-w-xl flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-pop outline-none data-[state=closed]:animate-pop-out data-[state=open]:animate-pop-in"
        >
          <Radix.Title className="sr-only">Search or jump to</Radix.Title>
          <PaletteBody
            close={(didNavigate) => {
              navigated.current = didNavigate;
              onOpenChange(false);
            }}
          />
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

function PaletteBody({ close }: { close: (navigated: boolean) => void }) {
  const [query, setQuery] = useState('');
  const { pages, records, actions, searching } = useCommands(close, query);
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const id = useId();

  const results = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const named = (command: Command) => matches(command, words);
    // Records were already matched by the workspace's own search.
    return [...pages.filter(named), ...records, ...actions.filter(named)];
  }, [pages, records, actions, query]);

  const active = results[Math.min(activeIndex, results.length - 1)];

  const move = (index: number) => {
    const next = (index + results.length) % results.length;
    setActiveIndex(next);
    listRef.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // Enter that confirms an IME composition must not run a command.
    if (!results.length || e.nativeEvent.isComposing) return;
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(activeIndex + 1),
      ArrowUp: () => move(activeIndex - 1),
      Enter: () => active?.run(),
    };
    const handler = keys[e.key];
    if (!handler) return;
    e.preventDefault();
    handler();
  };

  return (
    <>
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search aria-hidden className="size-4 shrink-0 text-ink-muted" />
        <input
          role="combobox"
          aria-label="Search pages, pull requests, projects and commands"
          aria-expanded
          aria-controls={`${id}-list`}
          aria-activedescendant={active && `${id}-${active.id}`}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          placeholder="Search or jump to"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={onKeyDown}
          className="h-13 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-ink-muted focus-visible:outline-none sm:text-[0.9375rem]"
        />
        <Kbd className="hidden sm:inline-flex">Esc</Kbd>
        <IconButton
          label="Close"
          size="sm"
          className="-mr-2 sm:hidden"
          onClick={() => close(false)}
        >
          <X aria-hidden />
        </IconButton>
      </div>
      <div
        ref={listRef}
        id={`${id}-list`}
        role="listbox"
        aria-label="Results"
        className="min-h-0 flex-1 overflow-y-auto p-2"
      >
        {results.map((command, index) => (
          <div key={command.id}>
            {command.group !== results[index - 1]?.group && (
              <p
                role="presentation"
                className="px-2.5 pt-2.5 pb-1 text-xs text-ink-muted first:pt-1"
              >
                {command.group}
              </p>
            )}
            <div
              role="option"
              id={`${id}-${command.id}`}
              data-index={index}
              aria-selected={command === active}
              onClick={command.run}
              onPointerMove={() => index !== activeIndex && setActiveIndex(index)}
              className="group flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-2.5 py-1.5 text-sm text-ink-2 aria-selected:bg-surface-3 aria-selected:text-ink [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-ink-muted"
            >
              {command.icon}
              <span className="min-w-0 flex-1 truncate">{command.label}</span>
              {command.detail && (
                <span className="hidden max-w-[45%] truncate text-[0.8125rem] text-ink-muted sm:block">
                  {command.detail}
                </span>
              )}
              <CornerDownLeft aria-hidden className="opacity-0 group-aria-selected:opacity-100" />
            </div>
          </div>
        ))}
        {!results.length && !searching && (
          <p className="px-4 py-10 text-center text-sm text-ink-muted">
            Nothing matches <span className="font-medium text-ink">{query}</span>. Try a page name,
            a repository or a pull request number.
          </p>
        )}
      </div>
      <p role="status" className="sr-only">
        {results.length === 1 ? '1 result' : `${results.length} results`}
      </p>
    </>
  );
}

function useCommands(close: (navigated: boolean) => void, query: string) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { theme, toggle } = useTheme();
  const { status } = useAuth();
  const { hits, searching } = useWorkspaceSearch(query);

  const commands = useMemo(() => {
    const go = (to: string) => () => {
      close(to !== pathname);
      void navigate(to);
    };
    const pages = NAV_ITEMS.map<Command>(({ to, label, icon: Icon, keywords }) => ({
      id: `page:${to}`,
      group: 'Go to',
      label,
      icon: <Icon aria-hidden />,
      search: `${label} ${keywords}`.toLowerCase(),
      run: go(to),
    }));
    const records = hits.map<Command>((hit) => ({
      id: `record:${hit.kind}:${hit.id}`,
      group:
        hit.kind === 'project'
          ? 'Projects'
          : query.trim()
            ? 'Pull requests'
            : 'Recent pull requests',
      label: hit.title,
      detail: hit.detail,
      icon: hit.kind === 'project' ? <Boxes aria-hidden /> : <GitPullRequest aria-hidden />,
      search: '',
      run: go(hit.to),
    }));
    const actions: Command[] = [
      {
        id: 'action:tour',
        group: 'Actions',
        label: 'Open the guided tour',
        icon: <Route aria-hidden />,
        search: 'open the guided tour help guide tutorial how to demo autopilot try',
        run: go('/tryme'),
      },
      {
        id: 'action:theme',
        group: 'Actions',
        label: theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
        icon: theme === 'dark' ? <Sun aria-hidden /> : <Moon aria-hidden />,
        search: 'switch theme dark light mode appearance',
        run: () => {
          toggle();
          close(false);
        },
      },
    ];
    if (status === 'anonymous') {
      actions.push({
        id: 'action:sign-in',
        group: 'Actions',
        label: 'Sign in',
        icon: <LogIn aria-hidden />,
        search: 'sign in log in login account',
        run: go(authHref('/login', sectionOf(pathname))),
      });
    }
    return { pages, records, actions };
  }, [close, navigate, pathname, theme, toggle, status, hits, query]);
  return { ...commands, searching };
}

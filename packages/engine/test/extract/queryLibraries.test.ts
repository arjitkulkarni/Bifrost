import { describe, expect, it } from 'vitest';
import { consumer, extract } from './helpers';

/**
 * Query libraries give a response to more functions than the one that loads it. What only
 * `getNextPageParam` or a caller's `onSuccess` reads breaks just as silently when it is renamed.
 */

const fieldsReadBy = (code: string, path = '/api/x'): string[] => {
  const call = consumer(
    extract({
      'src/a.tsx': `const get = async () => (await fetch('/api/x')).json();
const show = (value) => console.log(String(value));
${code}`,
    }),
    `GET ${path}`,
  );
  const fields = [...new Set(call.reads.map((r) => r.path.join('.')))].sort();
  return [...fields, ...(call.untraced ?? []).map((path) => `?${path.join('.')}`)];
};

const component = (body: string) => `export function C() { ${body} }`;

describe('functions in the options of a query', () => {
  it.each([
    [
      'the cursor of an infinite query',
      'useInfiniteQuery({ queryKey: [1], queryFn: get, getNextPageParam: (last) => last.next })',
      'q.data.pages.map((p) => show(p.items))',
      ['items', 'next'],
    ],
    [
      'all pages',
      'useInfiniteQuery({ queryKey: [1], queryFn: get, getNextPageParam: (last, all) => (all[0].total > 9 ? 1 : null) })',
      'q.data.pages.map((p) => show(p.items))',
      ['items', 'total'],
    ],
    [
      'a selection from pages',
      'useInfiniteQuery({ queryKey: [1], queryFn: get, select: (d) => d.pages.flatMap((p) => p.items) })',
      'q.data.map((item) => show(item.id))',
      ['items', 'items.id'],
    ],
    [
      'a selection given as the third argument',
      "useQuery(['x'], get, { select: (d) => d.user })",
      'show(q.data.name)',
      ['user', 'user.name'],
    ],
    [
      'polling until a state is reached',
      "useQuery({ queryKey: [1], queryFn: get, refetchInterval: (q) => (q.state.data?.status === 'done' ? false : 99) })",
      'show(q.data.name)',
      ['name', 'status'],
    ],
    [
      'polling in older versions',
      "useQuery([1], get, { refetchInterval: (data) => (data?.status === 'done' ? false : 99) })",
      'show(q.data.name)',
      ['name', 'status'],
    ],
    [
      'onSuccess of SWR',
      "useSWR('k', get, { onSuccess: (d) => show(d.email) })",
      'show(q.data.name)',
      ['email', 'name'],
    ],
    [
      'the previous page in the key of SWR',
      "useSWRInfinite((i, prev) => (prev && !prev.next ? null : '/k' + i), get)",
      'q.data.map((p) => show(p.items))',
      ['items', 'next'],
    ],
  ])('%s', (_name, hook, use, expected) => {
    expect(fieldsReadBy(component(`const q = ${hook}; return ${use};`))).toEqual(expected);
  });

  it.each([
    ['onSuccess', 'useMutation({ mutationFn: get, onSuccess: (u) => show(u.id) })', 'm.mutate(1)'],
    ['onSettled', 'useMutation({ mutationFn: get, onSettled: (u) => show(u.id) })', 'm.mutate(1)'],
    ['the second argument', 'useMutation(get, { onSuccess: (u) => show(u.id) })', 'm.mutate(1)'],
    [
      'the options of one call',
      'useMutation({ mutationFn: get })',
      'm.mutate(1, { onSuccess: (u) => show(u.id) })',
    ],
    ['the awaited result', 'useMutation(get)', 'm.mutateAsync(1).then((u) => show(u.id))'],
    ['the trigger of SWR', "useSWRMutation('/k', get)", 'm.trigger().then((u) => show(u.id))'],
  ])('%s of a mutation', (_name, hook, use) => {
    const code = component(`const m = ${hook}; return <a onClick={() => ${use}} />;`);
    expect(fieldsReadBy(code)).toEqual(['id']);
  });

  it('does not invent a use of the result when `mutate` is an event handler', () => {
    const code = component(
      'const { mutate } = useMutation({ mutationFn: get }); return <form onSubmit={mutate} />;',
    );
    expect(fieldsReadBy(code)).toEqual([]);
  });
});

describe('callbacks that somebody else provides', () => {
  const HOOK = 'const m = useCreate({ team: 1, onSuccess: (u) => show(u.id) }); return m.mutate();';
  it.each([
    ['all options', '(options) => useMutation({ mutationFn: get, ...options })'],
    ['the rest', '({ team, ...rest }) => useMutation({ mutationFn: get, ...rest })'],
    ['one by name', '({ onSuccess }) => useMutation({ mutationFn: get, onSuccess })'],
    ['a member', '(o) => useMutation({ mutationFn: get, onSuccess: o?.onSuccess })'],
    ['a call', '(o) => useMutation({ mutationFn: get, onSuccess: (u) => o.onSuccess?.(u) })'],
  ])('follows a hook that passes on %s', (_name, hook) => {
    expect(fieldsReadBy(`const useCreate = ${hook};\n${component(HOOK)}`)).toEqual(['id']);
  });

  it('follows component props through several components', () => {
    const code = `function Inner({ onSaved }) { return <a onClick={async () => onSaved(await get())} />; }
function Form(props) { return <Inner onSaved={props.onDone} />; }
export const Page = () => <Form onDone={(u) => show(u.id)} />;`;
    expect(fieldsReadBy(code)).toEqual(['id']);
  });

  it.each([
    [
      'options of a package',
      "import { defaults } from 'pkg';\nexport const useX = () => useMutation({ mutationFn: get, ...defaults });",
    ],
    [
      'a component that is rendered elsewhere',
      'export function Form({ onSaved }) { return <a onClick={async () => onSaved(await get())} />; }',
    ],
  ])('does not claim to know what %s read', (_name, code) => {
    expect(fieldsReadBy(code)).toEqual(['?']);
  });

  it('ends when functions pass their options to themselves', () => {
    const calls = 'f(options); f({ ...options }); g(options.next);'.repeat(8);
    const code = `function f(options) { ${calls} get().then((u) => options.done(u)); }
function g(options) { ${calls} }
f({ done: (u) => show(u.id), next: { done: (u) => show(u.name) } });`;
    // Giving up is fine here; an empty answer would claim that nothing is read.
    expect(fieldsReadBy(code)).toEqual(['?']);
  });
});

describe('other ways a response travels', () => {
  const LOADED = `const [user, setUser] = useState(null);
useEffect(() => { get().then(setUser); }, []);`;

  it.each([
    ['an effect', 'useEffect(() => { show(1); }, [user]);', ['name']],
    ['a memo', 'const id = useMemo(() => user.id, [user]); show(id);', ['id', 'name']],
  ])('knows that %s only compares its dependencies', (_name, hook, expected) => {
    expect(fieldsReadBy(component(`${LOADED} ${hook} return show(user.name);`))).toEqual(expected);
  });

  it.each([
    ['in an object', '<Ctx.Provider value={{ user }} />', 'show(useContext(Ctx).user.name)'],
    ['as it is', '<Ctx.Provider value={user} />', 'show(useContext(Ctx).name)'],
    ['in newer versions', '<Ctx value={user} />', 'show(use(Ctx).name)'],
  ])('follows a context %s', (_name, provider, use) => {
    const code = `const Ctx = createContext(null);
${component(`${LOADED} return ${provider};`)}
export const Reader = () => ${use};`;
    expect(fieldsReadBy(code)).toEqual(['name']);
  });

  it('follows an action into its reducer', () => {
    const code = `const reducer = (state, action) => (action.user ? { me: action.user } : state);
${component('const [s, dispatch] = useReducer(reducer, {}); get().then((user) => dispatch({ user })); return show(s.me.name);')}`;
    expect(fieldsReadBy(code)).toEqual(['name']);
  });

  it.each([
    [
      'a context nobody is seen to read',
      `export const Ctx = createContext(null);
${component(`${LOADED} return <Ctx.Provider value={user} />;`)}`,
    ],
    [
      'a store that is not known',
      component(
        'const dispatch = useDispatch(); get().then((user) => dispatch({ user })); return null;',
      ),
    ],
    [
      'a machine',
      component(
        'const [s, send] = useMachine(machine); get().then((user) => send({ user })); return show(s.user.name);',
      ),
    ],
    ['a method that a response does not have', 'get().then((user) => user.present());'],
  ])('does not claim to know what happens to it in %s', (_name, code) => {
    expect(fieldsReadBy(code)).toEqual(['?']);
  });

  it('applies the operators of an observable one after the other', () => {
    const service = (operators: string) => `import { HttpClient } from '@angular/common/http';
class Users { constructor(private http: HttpClient) {}
  all() { return this.http.get('/api/y').pipe(${operators}); } }
class Page { constructor(private users: Users) {}
  init() { this.users.all().subscribe((u: any) => show(u.name)); } }`;
    const read = (operators: string) => fieldsReadBy(service(operators), '/api/y');
    expect(read('map((body: any) => body.user), tap((u) => show(u.id))')).toEqual([
      'user',
      'user.id',
      'user.name',
    ]);
    expect(read('toViewModel()')).toEqual(['?']);
  });
});

import type { Pair } from './run';

/** Screens built on query libraries, where the response also goes to functions in the options. */

const FEED_API = `import express from 'express';
const app = express();
interface Post { id: string; text: string; author: { handle: string } }
interface Page<T> { items: T[]; next: string | null; total: number }
declare function page(cursor?: string): Promise<Page<Post>>;
app.get('/api/feed', async (req, res, next) => {
  try {
    res.json(await page(req.query.cursor as string));
  } catch (error) {
    next(error);
  }
});
`;

const USER_API = `import { Router } from 'express';
interface User { id: string; name: string; email: string }
declare const users: { create(body: unknown): Promise<User> };
export const router = Router();
router.post('/api/users', async (req, res) => {
  const user = await users.create(req.body);
  res.status(201).json({ user });
});
`;

export const libraries: Pair[] = [
  {
    name: 'infinite feed whose cursor is read in the options only',
    endpoint: 'GET /api/feed',
    api: { 'src/app.ts': FEED_API },
    web: {
      'src/Feed.tsx': `import { useInfiniteQuery } from '@tanstack/react-query';
const getFeed = async ({ pageParam }: { pageParam?: string }) =>
  (await fetch('/api/feed?cursor=' + pageParam)).json();
export function Feed() {
  const { data, fetchNextPage } = useInfiniteQuery({
    queryKey: ['feed'],
    queryFn: getFeed,
    initialPageParam: undefined,
    getNextPageParam: (last) => last.next,
  });
  const posts = data?.pages.flatMap((p) => p.items);
  return (
    <ul onClick={() => fetchNextPage()}>
      {posts?.map((post) => <li key={post.id}>{post.text} {post.author.handle}</li>)}
    </ul>
  );
}
`,
    },
    reads: ['items', 'items.author', 'items.author.handle', 'items.id', 'items.text', 'next'],
    changes: [
      {
        title: 'renames the cursor',
        edits: { 'src/app.ts': [['next: string | null', 'nextCursor: string | null']] },
        expect: 'failed',
        fields: ['next'],
      },
      {
        title: 'drops the total, which nobody shows',
        edits: { 'src/app.ts': [['; total: number', '']] },
        expect: 'passed',
      },
      {
        title: 'renames a field of the author',
        edits: { 'src/app.ts': [['handle: string', 'username: string']] },
        expect: 'failed',
        fields: ['items.author.handle'],
      },
    ],
  },
  {
    name: 'mutation hook whose callers react to the created user',
    endpoint: 'POST /api/users',
    api: { 'src/users.ts': USER_API },
    web: {
      'src/useCreateUser.ts': `import { useMutation } from '@tanstack/react-query';
import axios from 'axios';
export const useCreateUser = (options = {}) =>
  useMutation({
    mutationFn: async (values) => (await axios.post('/api/users', values)).data,
    ...options,
  });
`,
      'src/SignUp.tsx': `import { useCreateUser } from './useCreateUser';
export function SignUp({ navigate }) {
  const { mutate, isPending } = useCreateUser({
    onSuccess: ({ user }) => navigate('/users/' + user.id),
  });
  return <button disabled={isPending} onClick={() => mutate({ name: 'Ada' })}>Join</button>;
}
`,
      'src/Invite.tsx': `import { useCreateUser } from './useCreateUser';
export function Invite({ toast }) {
  const { mutate } = useCreateUser();
  const invite = () => mutate({}, { onSuccess: (body) => toast('Sent to ' + body.user.email) });
  return <button onClick={invite}>Invite</button>;
}
`,
    },
    reads: ['user', 'user.email', 'user.id'],
    changes: [
      {
        title: 'answers without the envelope',
        edits: { 'src/users.ts': [['json({ user })', 'json(user)']] },
        expect: 'failed',
        fields: ['user'],
      },
      {
        title: 'no longer sends the address',
        edits: { 'src/users.ts': [['; email: string', '']] },
        expect: 'failed',
        fields: ['user.email'],
        cites: ['src/Invite.tsx'],
      },
      {
        title: 'no longer sends the name',
        edits: { 'src/users.ts': [['name: string; ', '']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'selection given as the third argument of a query',
    endpoint: 'GET /api/feed',
    api: { 'src/app.ts': FEED_API },
    web: {
      'src/Latest.jsx': `import { useQuery } from 'react-query';
const load = () => fetch('/api/feed').then((res) => res.json());
export function Latest() {
  const { data: post } = useQuery(['latest'], load, {
    select: (page) => page.items[0],
    refetchInterval: 5000,
  });
  return post ? <p>{post.text}</p> : null;
}
`,
    },
    reads: ['items', 'items.text'],
    changes: [
      {
        title: 'adds a field with the name of a selected one',
        edits: { 'src/app.ts': [['total: number', 'total: number; text?: string']] },
        expect: 'passed',
      },
      {
        title: 'renames the text',
        edits: { 'src/app.ts': [['text: string', 'body: string']] },
        expect: 'failed',
        fields: ['items.text'],
      },
    ],
  },
  {
    name: 'signed-in user in a React context',
    endpoint: 'GET /api/me',
    api: {
      'src/app.ts': `import express from 'express';
const app = express();
interface Me { id: string; name: string; email: string; plan: string }
declare const sessions: { user(token?: string): Promise<Me> };
app.get('/api/me', async (req, res) => res.json(await sessions.user(req.headers.authorization)));
`,
    },
    web: {
      'src/session.jsx': `import { createContext, useContext, useEffect, useMemo, useState } from 'react';
const SessionContext = createContext(null);
export function SessionProvider({ children }) {
  const [user, setUser] = useState(null);
  useEffect(() => {
    fetch('/api/me').then((res) => res.json()).then(setUser);
  }, []);
  const session = useMemo(() => ({ user, signOut: () => setUser(null) }), [user]);
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}
export const useSession = () => useContext(SessionContext);
`,
      'src/Header.jsx': `import { useEffect } from 'react';
import { useSession } from './session';
export function Header() {
  const { user, signOut } = useSession();
  useEffect(() => {
    document.title = user ? user.name : 'Welcome';
  }, [user]);
  return <button onClick={signOut}>{user?.email}</button>;
}
`,
    },
    reads: ['email', 'name'],
    changes: [
      {
        title: 'renames the name',
        edits: { 'src/app.ts': [['name: string', 'fullName: string']] },
        expect: 'failed',
        fields: ['name'],
        cites: ['src/Header.jsx'],
      },
      {
        title: 'drops the plan, which no component reads',
        edits: { 'src/app.ts': [['; plan: string', '']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'list kept by a reducer',
    endpoint: 'GET /api/feed',
    api: { 'src/app.ts': FEED_API },
    web: {
      'src/Board.jsx': `import { useEffect, useReducer } from 'react';
function reducer(state, action) {
  switch (action.type) {
    case 'loading':
      return { ...state, isLoading: true };
    case 'loaded':
      return { posts: action.page.items, total: action.page.total, isLoading: false };
    default:
      return state;
  }
}
export function Board() {
  const [state, dispatch] = useReducer(reducer, { posts: [], total: 0, isLoading: false });
  useEffect(() => {
    dispatch({ type: 'loading' });
    fetch('/api/feed').then((res) => res.json()).then((page) => dispatch({ type: 'loaded', page }));
  }, []);
  return <ol title={state.total + ' posts'}>{state.posts.map((post) => <li key={post.id}>{post.text}</li>)}</ol>;
}
`,
    },
    reads: ['items', 'items.id', 'items.text', 'total'],
    changes: [
      {
        title: 'renames the text',
        edits: { 'src/app.ts': [['text: string', 'body: string']] },
        expect: 'failed',
        fields: ['items.text'],
      },
      {
        title: 'drops the cursor, which is not used here',
        edits: { 'src/app.ts': [['next: string | null; ', '']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'Angular service that unpacks the answer in a pipe',
    endpoint: 'GET /api/feed',
    api: { 'src/app.ts': FEED_API },
    web: {
      'src/feed.service.ts': `import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { catchError, map, of, shareReplay } from 'rxjs';
@Injectable({ providedIn: 'root' })
export class FeedService {
  constructor(private readonly http: HttpClient) {}
  posts() {
    return this.http.get('/api/feed').pipe(
      map((page: any) => page.items),
      shareReplay(1),
      catchError(() => of([])),
    );
  }
}
`,
      'src/feed.component.ts': `import { Component } from '@angular/core';
import { FeedService } from './feed.service';
@Component({ selector: 'app-feed', template: '<p>{{ titles }}</p>' })
export class FeedComponent {
  titles = '';
  constructor(private readonly feed: FeedService) {
    this.feed.posts().subscribe((posts) => {
      this.titles = posts.map((post: any) => post.text + post.author.handle).join();
    });
  }
}
`,
    },
    reads: ['items', 'items.author', 'items.author.handle', 'items.text'],
    changes: [
      {
        title: 'renames the list',
        edits: { 'src/app.ts': [['items: T[]', 'results: T[]']] },
        expect: 'failed',
        fields: ['items'],
      },
      {
        title: 'renames the handle',
        edits: { 'src/app.ts': [['handle: string', 'username: string']] },
        expect: 'failed',
        fields: ['items.author.handle'],
      },
      {
        title: 'drops the identifiers',
        edits: { 'src/app.ts': [['id: string; ', '']] },
        expect: 'passed',
      },
    ],
  },
];
